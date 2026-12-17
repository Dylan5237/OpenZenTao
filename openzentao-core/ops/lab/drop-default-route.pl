#!/usr/bin/perl
# Delete the IPv4 default route via rtnetlink (RTM_DELROUTE).
# Used by the ZenTao container entrypoint because the image has no ip/route tool.
use strict;
use warnings;

my $sock;
socket($sock, 16, 3, 0) or exit 0; # AF_NETLINK, SOCK_RAW, NETLINK_ROUTE

my $rtmsg = pack('CCCCCCCCL', 2, 0, 0, 0, 254, 3, 0, 1, 0); # AF_INET default in main table
my $nlmsg = pack('LSSLL', 16 + length($rtmsg), 25, 5, 1, 0); # RTM_DELROUTE, REQUEST|ACK
my $addr  = pack('SSLL', 16, 0, 0, 0);

send($sock, $nlmsg . $rtmsg, 0, $addr) or exit 0;

my $buf = '';
eval {
    local $SIG{ALRM} = sub { die "timeout\n"; };
    alarm 3;
    recv($sock, $buf, 4096, 0);
    alarm 0;
};
exit 0;
