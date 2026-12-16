#!/bin/bash
# Remove the IPv4 default route inside the ZenTao container so it has no
# outbound network path. The SQL subnet route stays, and host-published ports
# still reach Apache through Docker's proxy.
/usr/bin/perl /lab/drop-default-route.pl || true
exec /usr/bin/entrypoint.sh "$@"
