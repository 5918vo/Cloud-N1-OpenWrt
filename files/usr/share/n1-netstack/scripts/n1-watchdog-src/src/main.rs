// n1-watchdog — N1 旁路由轻量探活自愈守护（Rust 版）
//
// 行为对齐原 /mnt/mmcblk2p4/net-stack/scripts/watchdog.sh:
//   * 所有状态/日志只写 /tmp（零 eMMC 写入）
//   * 每 2 分钟跑一次（cron），单实例（flock）
//   * 规则/订阅热重载期间（update-rules-and-sub.sh 在跑）直接跳过
//   * 连续失败 2 次才重启；任意一次成功即清零
//   * 同一服务 600s 内最多自动重启 2 次，超限只记 [COOLDOWN]
//
// 用法:
//   n1-watchdog             正常探活（cron 用）
//   n1-watchdog --dry-run   只探活、不重启（状态写入独立目录，可反复演练）
//
// 测试钩子（仅排障用，cron 不会设置）:
//   WD_FORCE_FAIL="mosdns"  强制把指定服务判为失败（逗号分隔多个）

use std::env;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::os::unix::io::AsRawFd;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const LOG_MAX: usize = 200;
const LOG_KEEP: usize = 100;
const FAIL_THRESHOLD: i32 = 2;
const COOLDOWN_WINDOW: i64 = 600;
const COOLDOWN_MAX: usize = 2;
const DNS_TIMEOUT: Duration = Duration::from_secs(3);

const STATE_DIR: &str = "/tmp/n1-watchdog-state";
const LOG_PATH: &str = "/tmp/n1-watchdog.log";
const LOCK_PATH: &str = "/tmp/n1-watchdog.lock";

// ---------- libc FFI（musl 静态链接，无需外部 crate） ----------
#[repr(C)]
struct Tm {
    tm_sec: i32,
    tm_min: i32,
    tm_hour: i32,
    tm_mday: i32,
    tm_mon: i32,
    tm_year: i32,
    tm_wday: i32,
    tm_yday: i32,
    tm_isdst: i32,
    tm_gmtoff: i64,
    tm_zone: *const u8,
}

extern "C" {
    fn localtime_r(timep: *const i64, result: *mut Tm) -> *mut Tm;
    fn flock(fd: i32, operation: i32) -> i32;
    fn tzset();
}

/// busybox 的 date 读 /etc/TZ，而 musl 的 localtime_r 只认 TZ 环境变量。
/// 启动时若 TZ 未设置，就把 /etc/TZ 的内容（如 CST-8）塞进 TZ。
fn init_timezone() {
    if env::var("TZ").is_ok() {
        return;
    }
    if let Ok(tz) = fs::read_to_string("/etc/TZ") {
        let tz = tz.trim();
        if !tz.is_empty() {
            env::set_var("TZ", tz);
            unsafe { tzset(); }
        }
    }
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn local_tm() -> Tm {
    let t = now_secs();
    let mut tm: Tm = unsafe { std::mem::zeroed() };
    unsafe {
        localtime_r(&t, &mut tm);
    }
    tm
}

/// "%Y-%m-%d %H:%M:%S"
fn ts_log() -> String {
    let tm = local_tm();
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec
    )
}

/// "%Y-%m-%dT%H:%M:%S%z"
fn ts_iso() -> String {
    let tm = local_tm();
    let off = tm.tm_gmtoff;
    let sign = if off < 0 { '-' } else { '+' };
    let a = off.abs();
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}{}{:02}{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec,
        sign,
        a / 3600,
        (a % 3600) / 60
    )
}

// ---------- 日志 ----------
fn trim_log() {
    if let Ok(s) = fs::read_to_string(LOG_PATH) {
        let lines: Vec<&str> = s.lines().collect();
        if lines.len() > LOG_MAX {
            let start = lines.len() - LOG_KEEP;
            let mut out = lines[start..].join("\n");
            out.push('\n');
            let _ = fs::write(LOG_PATH, out);
        }
    }
}

fn log_line(msg: &str) {
    let line = format!("{} {}\n", ts_log(), msg);
    if let Ok(mut f) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(LOG_PATH)
    {
        let _ = f.write_all(line.as_bytes());
    }
    trim_log();
}

// ---------- 状态读写 ----------
fn read_int(path: &str) -> Option<i32> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| s.trim().parse::<i32>().ok())
}

fn acquire_lock() -> Option<fs::File> {
    let f = OpenOptions::new()
        .create(true)
        .write(true)
        .open(LOCK_PATH)
        .ok()?;
    // LOCK_EX = 2, LOCK_NB = 4
    let rc = unsafe { flock(f.as_raw_fd(), 2 | 4) };
    if rc == 0 {
        Some(f)
    } else {
        None
    }
}

// ---------- 避让自动更新 ----------
fn update_running(state_dir: &str) -> bool {
    if let Ok(rd) = fs::read_dir("/proc") {
        for e in rd.flatten() {
            let name = e.file_name();
            let s = name.to_string_lossy();
            if s.is_empty() || !s.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            if s.parse::<u32>().ok() == Some(std::process::id()) {
                continue;
            }
            if let Ok(cmd) = fs::read(format!("/proc/{}/cmdline", s)) {
                if String::from_utf8_lossy(&cmd).contains("update-rules-and-sub.sh") {
                    return true;
                }
            }
        }
    }
    for f in ["/tmp/n1-update.lock", "/tmp/n1-update.run"] {
        if Path::new(f).exists() {
            return true;
        }
    }
    Path::new(&format!("{}/update.lock", state_dir)).exists()
}

// ---------- 探活 ----------
fn skip_name(r: &[u8], mut pos: usize) -> Option<usize> {
    loop {
        if pos >= r.len() {
            return None;
        }
        let b = r[pos];
        if b == 0 {
            return Some(pos + 1);
        }
        if b & 0xc0 == 0xc0 {
            return Some(pos + 2);
        }
        pos += 1 + b as usize;
    }
}

/// 最小 DNS A 查询（UDP），返回应答里的 IPv4 地址
fn dns_query_a(server: SocketAddr, name: &str, timeout: Duration) -> Option<Vec<Ipv4Addr>> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.set_read_timeout(Some(timeout)).ok()?;
    sock.connect(server).ok()?;
    let mut q: Vec<u8> = Vec::with_capacity(64);
    q.extend_from_slice(&[0x12, 0x34]); // id
    q.extend_from_slice(&[0x01, 0x00]); // flags: RD
    q.extend_from_slice(&[0x00, 0x01]); // qdcount
    q.extend_from_slice(&[0x00, 0x00, 0x00, 0x00, 0x00, 0x00]); // an/ns/ar
    for label in name.split('.') {
        q.push(label.len() as u8);
        q.extend_from_slice(label.as_bytes());
    }
    q.push(0);
    q.extend_from_slice(&[0x00, 0x01]); // qtype A
    q.extend_from_slice(&[0x00, 0x01]); // qclass IN
    sock.send(&q).ok()?;
    let mut buf = [0u8; 512];
    let n = sock.recv(&mut buf).ok()?;
    let r = &buf[..n];
    if r.len() < 12 {
        return None;
    }
    let flags = u16::from_be_bytes([r[2], r[3]]);
    if flags & 0x000f != 0 {
        return None; // rcode != 0
    }
    let qd = u16::from_be_bytes([r[4], r[5]]) as usize;
    let an = u16::from_be_bytes([r[6], r[7]]) as usize;
    let mut pos = 12;
    for _ in 0..qd {
        pos = skip_name(r, pos)?;
        pos += 4;
        if pos > r.len() {
            return None;
        }
    }
    let mut ips = Vec::new();
    for _ in 0..an {
        pos = skip_name(r, pos)?;
        if pos + 10 > r.len() {
            break;
        }
        let typ = u16::from_be_bytes([r[pos], r[pos + 1]]);
        let class = u16::from_be_bytes([r[pos + 2], r[pos + 3]]);
        let rdlen = u16::from_be_bytes([r[pos + 8], r[pos + 9]]) as usize;
        pos += 10;
        if pos + rdlen > r.len() {
            break;
        }
        if typ == 1 && class == 1 && rdlen == 4 {
            ips.push(Ipv4Addr::new(r[pos], r[pos + 1], r[pos + 2], r[pos + 3]));
        }
        pos += rdlen;
    }
    Some(ips)
}

fn http_status(host: &str, path: &str, timeout: Duration) -> Option<u16> {
    let addr: SocketAddr = host.parse().ok()?;
    let mut s = TcpStream::connect_timeout(&addr, timeout).ok()?;
    s.set_read_timeout(Some(timeout)).ok()?;
    s.set_write_timeout(Some(timeout)).ok()?;
    let req = format!(
        "GET {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        path, host
    );
    s.write_all(req.as_bytes()).ok()?;
    let mut buf = [0u8; 128];
    let n = s.read(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf[..n]);
    let first = text.lines().next()?;
    let code = first.split_whitespace().nth(1)?;
    code.parse::<u16>().ok()
}

fn listening_port(port: u16) -> bool {
    for f in ["/proc/net/tcp", "/proc/net/tcp6"] {
        if let Ok(s) = fs::read_to_string(f) {
            for line in s.lines().skip(1) {
                let cols: Vec<&str> = line.split_whitespace().collect();
                if cols.len() < 4 || cols[3] != "0A" {
                    continue;
                }
                if let Some(p) = cols[1].rsplit(':').next() {
                    if u16::from_str_radix(p, 16).map(|x| x == port).unwrap_or(false) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn mosdns_ok() -> bool {
    let addr: SocketAddr = "127.0.0.1:53".parse().unwrap();
    if let Some(ips) = dns_query_a(addr, "www.baidu.com", DNS_TIMEOUT) {
        if ips
            .iter()
            .any(|ip| !ip.is_unspecified() && !ip.is_loopback())
        {
            return true;
        }
    }
    // 兜底：metrics 端口活着说明进程与 HTTP 栈正常
    http_status("127.0.0.1:9090", "/metrics", Duration::from_secs(2)) == Some(200)
}

fn mihomo_ok() -> bool {
    // 9095 的 /version 无论是否带 secret 都应回 200 或 401
    match http_status("127.0.0.1:9095", "/version", Duration::from_secs(3)) {
        Some(200) | Some(401) => {}
        _ => return false,
    }
    listening_port(7890) && listening_port(7893)
}

fn tproxy_ok() -> bool {
    Command::new("nft")
        .args(["list", "table", "ip", "n1_tproxy"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn forced_fail(svc: &str) -> bool {
    match env::var("WD_FORCE_FAIL") {
        Ok(v) => v.split(',').any(|x| x.trim() == svc),
        Err(_) => false,
    }
}

// ---------- 失败计数 / 冷却 / 重启 ----------
fn do_restart(svc: &str, dry: bool, state_dir: &str) {
    if dry {
        log_line(&format!(
            "[DRY] would restart {} (连续失败 {} 次)",
            svc, FAIL_THRESHOLD
        ));
        return;
    }
    let cur = read_int(&format!("{}/{}.fail", state_dir, svc)).unwrap_or(FAIL_THRESHOLD);
    log_line(&format!("[RESTART] {} restart (连续失败 {} 次)", svc, cur));
    let out = Command::new(format!("/etc/init.d/{}", svc))
        .arg("restart")
        .output();
    match out {
        Ok(o) => {
            if let Ok(mut f) = OpenOptions::new()
                .create(true)
                .append(true)
                .open(LOG_PATH)
            {
                let _ = f.write_all(&o.stdout);
                if !o.stdout.is_empty() && !o.stdout.ends_with(b"\n") {
                    let _ = f.write_all(b"\n");
                }
                let _ = f.write_all(&o.stderr);
                if !o.stderr.is_empty() && !o.stderr.ends_with(b"\n") {
                    let _ = f.write_all(b"\n");
                }
            }
            if o.status.success() {
                log_line(&format!("[RESTART-OK] {}", svc));
            } else {
                log_line(&format!(
                    "[RESTART-FAIL] {} rc={}",
                    svc,
                    o.status.code().unwrap_or(-1)
                ));
            }
        }
        Err(e) => log_line(&format!("[RESTART-FAIL] {} rc=127 ({})", svc, e)),
    }
    trim_log();
}

fn handle(svc: &str, ok: bool, dry: bool, state_dir: &str) -> bool {
    let failf = format!("{}/{}.fail", state_dir, svc);
    let coolf = format!("{}/{}.restarts", state_dir, svc);

    if ok {
        if Path::new(&failf).exists() {
            let prev = read_int(&failf).unwrap_or(0);
            if prev > 0 {
                log_line(&format!(
                    "[RECOVER] {} 恢复，连续失败计数清零（原 {}）",
                    svc, prev
                ));
            }
            let _ = fs::remove_file(&failf);
        }
        return true;
    }

    let n = read_int(&failf).unwrap_or(0) + 1;
    let _ = fs::write(&failf, format!("{}\n", n));
    log_line(&format!(
        "[FAIL] {} 探活失败 ({}/{})",
        svc, n, FAIL_THRESHOLD
    ));
    if n < FAIL_THRESHOLD {
        return false;
    }

    let now = now_secs();
    let from = now - COOLDOWN_WINDOW;
    let mut keep: Vec<i64> = Vec::new();
    if let Ok(s) = fs::read_to_string(&coolf) {
        for tok in s.split_whitespace() {
            if let Ok(t) = tok.parse::<i64>() {
                if t >= from {
                    keep.push(t);
                }
            }
        }
    }
    if keep.len() >= COOLDOWN_MAX {
        log_line(&format!(
            "[COOLDOWN] {} 在 {}s 内已重启 {} 次，跳过本轮重启（需人工介入）",
            svc,
            COOLDOWN_WINDOW,
            keep.len()
        ));
        return false;
    }

    do_restart(svc, dry, state_dir);
    if !dry {
        let mut content = String::new();
        for t in &keep {
            content.push_str(&format!("{}\n", t));
        }
        content.push_str(&format!("{}\n", now));
        let _ = fs::write(&coolf, content);
        let _ = fs::write(&failf, "");
    }
    false
}

fn openwrt_release() -> String {
    if let Ok(s) = fs::read_to_string("/etc/openwrt_release") {
        for line in s.lines() {
            if let Some(rest) = line.strip_prefix("DISTRIB_RELEASE=") {
                return rest
                    .trim()
                    .trim_matches('\'')
                    .trim_matches('"')
                    .to_string();
            }
        }
    }
    "unknown".to_string()
}

fn json_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn main() {
    init_timezone();
    let args: Vec<String> = env::args().skip(1).collect();
    let dry = match args.as_slice() {
        [] => false,
        [a] if a == "--dry-run" || a == "--check-only" => true,
        _ => {
            eprintln!("usage: n1-watchdog [--dry-run]");
            std::process::exit(2);
        }
    };

    let state_dir = if dry {
        format!("{}/dry", STATE_DIR)
    } else {
        STATE_DIR.to_string()
    };
    let _ = fs::create_dir_all(&state_dir);

    let _lock = match acquire_lock() {
        Some(f) => f,
        None => return,
    };

    if update_running(&state_dir) {
        log_line("[SKIP] update-rules-and-sub.sh 正在运行，本轮跳过（不重启任何服务）");
        return;
    }

    let mut m_ok = mosdns_ok();
    let mut h_ok = mihomo_ok();
    let mut t_ok = tproxy_ok();

    if forced_fail("mosdns") {
        m_ok = false;
    }
    if forced_fail("mihomo") {
        h_ok = false;
    }
    if forced_fail("n1-tproxy") {
        t_ok = false;
    }

    // tproxy 只在 mihomo 正常时才单独重启（mihomo 挂了会顺带重建表）
    if !t_ok && !h_ok {
        log_line("[INFO] n1-tproxy 缺失但 mihomo 本身不健康，本轮只处理 mihomo");
        t_ok = true;
    }

    let rm_ok = handle("mosdns", m_ok, dry, &state_dir);
    let rh_ok = handle("mihomo", h_ok, dry, &state_dir);
    let rt_ok = handle("n1-tproxy", t_ok, dry, &state_dir);

    let status_of = |ok: bool| if ok { "ok" } else { "fail" };
    let json = format!(
        "{{\"ts\":\"{}\",\"mode\":\"{}\",\"mosdns\":\"{}\",\"mihomo\":\"{}\",\"n1-tproxy\":\"{}\",\"openwrt\":\"{}\"}}\n",
        ts_iso(),
        if dry { "dry-run" } else { "live" },
        status_of(rm_ok),
        status_of(rh_ok),
        status_of(rt_ok),
        json_escape(&openwrt_release())
    );
    let _ = fs::write(format!("{}/last.json", state_dir), json);

    if m_ok && h_ok && t_ok {
        log_line("[OK] mosdns/mihomo/n1-tproxy 全部健康");
        std::process::exit(0);
    }
    std::process::exit(1);
}
