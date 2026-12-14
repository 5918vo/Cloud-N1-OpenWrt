#!/bin/sh
set -e

CHINA_IP_FILE="/mnt/mmcblk2p4/net-stack/mosdns/rules/china_ip_list.txt"
NFT_TMP="/tmp/n1_tproxy.nft"
TABLE_NAME="n1_tproxy"
TPROXY_PORT="7893"
ROUTING_MARK="666"
FWMARK="1"
ROUTE_TABLE="100"

stop_tproxy() {
    nft delete table ip "$TABLE_NAME" 2>/dev/null || true
    while ip rule del fwmark "$FWMARK" table "$ROUTE_TABLE" 2>/dev/null; do :; done
    ip route flush table "$ROUTE_TABLE" 2>/dev/null || true
    rm -f "$NFT_TMP"
}

start_tproxy() {
    stop_tproxy

    modprobe nft_tproxy 2>/dev/null || true
    modprobe nft_socket 2>/dev/null || true

    ip rule add fwmark "$FWMARK" table "$ROUTE_TABLE" pref 100
    ip route replace local 0.0.0.0/0 dev lo table "$ROUTE_TABLE"

    {
        echo "table ip $TABLE_NAME {"
        echo "    set bypass_v4 {"
        echo "        type ipv4_addr"
        echo "        flags interval"
        echo "        auto-merge"
        echo "        elements = {"
        echo "            0.0.0.0/8,"
        echo "            10.0.0.0/8,"
        echo "            100.64.0.0/10,"
        echo "            127.0.0.0/8,"
        echo "            169.254.0.0/16,"
        echo "            172.16.0.0/12,"
        echo "            192.0.0.0/24,"
        echo "            192.0.2.0/24,"
        echo "            192.168.0.0/16,"
        echo "            224.0.0.0/4,"
        echo "            240.0.0.0/4,"
        echo "            255.255.255.255/32,"
        if [ -f "$CHINA_IP_FILE" ]; then
            awk '
                /^[[:space:]]*$/ { next }
                /^[[:space:]]*#/ { next }
                /:/ { next }
                /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+(\/[0-9]+)?$/ {
                    printf "            %s,\n", $1
                }
            ' "$CHINA_IP_FILE"
        fi
        echo "        }"
        echo "    }"
        echo ""
        echo "    chain prerouting {"
        echo "        type filter hook prerouting priority mangle; policy accept;"
        echo "        fib daddr type local return"
        echo "        meta mark $ROUTING_MARK return"
        echo "        ip daddr @bypass_v4 return"
        echo "        udp dport 53 return"
        echo "        tcp dport 53 return"
        echo "        meta l4proto { tcp, udp } meta mark set $FWMARK tproxy to 127.0.0.1:$TPROXY_PORT accept"
        echo "    }"
        echo "}"
    } > "$NFT_TMP"

    nft -f "$NFT_TMP"
    rm -f "$NFT_TMP"
}

case "$1" in
    start)
        start_tproxy
        ;;
    stop)
        stop_tproxy
        ;;
    restart)
        start_tproxy
        ;;
    *)
        echo "Usage: $0 {start|stop|restart}"
        exit 1
        ;;
esac
