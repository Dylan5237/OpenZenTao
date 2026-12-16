#!/bin/bash
# Remove the IPv4 default route inside the MariaDB container so it has no
# outbound network path while remaining reachable by the ZenTao container.
/usr/sbin/ip route del default 2>/dev/null || true
exec docker-entrypoint.sh "$@"
