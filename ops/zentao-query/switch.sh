#!/usr/bin/env bash
# Run the generated bundle inside the pinned ZenTao container, never in the web root.
set -euo pipefail
umask 077
export LC_ALL=C
base=/apps/zentao
root=$base/extension/custom
fail() { echo "bzt-query blocked: $1" >&2; exit 1; }
regular() { [[ ! -L "$1" && -f "$1" && $(stat -c %h -- "$1") == 1 ]]; }
absent() { [[ ! -L "$1" && ! -e "$1" ]]; }
digest() { sha256sum -- "$1" | cut -d' ' -f1; }
stage() {
    local f=$1 hash=$2
    printf %s "$DATA" | base64 -d > "$tmp/$(basename "$f").$hash"
    [[ $(digest "$tmp/$(basename "$f").$hash") == "$hash" ]] || fail "payload"
    php -n -l "$tmp/$(basename "$f").$hash" >/dev/null || fail "PHP"
    files+=("$f")
    hashes[$f]=$hash
}
matches() {
    regular "$root/$1" && [[ $(digest "$root/$1") == "${hashes[$1]}" ]]
}
put() {
    local f=$1
    absent "$root/$f" || fail "occupied path"
    # Hard link publishes a complete file without replacing any existing path.
    ln -- "$tmp/$(basename "$f").${hashes[$f]}" "$root/$f"
    rm -- "$tmp/$(basename "$f").${hashes[$f]}"
    chmod 0644 -- "$root/$f"
}
cleanup() {
    local status=$? f
    trap - EXIT
    set +e
    if [[ $status != 0 && $pending == install ]]; then
        for ((i=${#changed[@]}-1; i>=0; i--)); do
            f=${changed[i]}
            matches "$f" && rm -- "$root/$f"
        done
        for ((i=${#created[@]}-1; i>=0; i--)); do
            rmdir -- "$root/${created[i]}" 2>/dev/null
        done
    elif [[ $status != 0 && $pending == rollback ]]; then
        for ((i=${#changed[@]}-1; i>=0; i--)); do
            f=${changed[i]}
            absent "$root/$f" && put "$f"
        done
    fi
    # Only this script's own protected staging files.
    rm -f -- "$tmp/"*.php.*
    rmdir -- "$tmp"
    exit "$status"
}
main() {
    [[ $# == 1 && $1 =~ ^(check|install|verify|rollback)$ ]] || fail "mode"
    [[ $(id -u) == 0 && $(readlink -e "$root") == "$root" ]] || fail "root"
    cd "$base"
    exec 9<"$root"
    flock -n 9 || fail "busy"
    [[ $(php -n -r 'echo PHP_MAJOR_VERSION,".",PHP_MINOR_VERSION;') == 8.1 ]] || fail "PHP version"
    sha256sum --check --status <<'NATIVE' || fail "22.6 baseline"
c5c20d3c0fcf77f56dd9d41d2fd84ce69dbbf30e1a4f97aff1646c9c196b8a9c  module/holiday/model.php
b7b2ac0cab34ef60cf671315cc8ce0be52565c837959c2ceecbf7167d53c6c6b  module/user/model.php
d926709125ba701ae29a6b3965838c434983d7ffdeeca62c606a5b8fda6319d9  module/user/tao.php
dfecc5c141939ea91c9de153f14d47b6b9d327272578cdcc2a06097fef9b506d  module/common/model.php
959b6747addd694043414172b3edbf2d32f76babfa8f5276585a6dcaaf9b1cb6  module/product/model.php
345b8506d85d3d5c4a6fe1937716fde36e3ca5442426dc6d9169bf67ae46db46  module/project/model.php
25e700d0760be030e5502f7407f0fd5b451879d88b6a31d850df62df9260cbe0  module/execution/model.php
165293bdc29f256a77a6f249b18a7f38e687d50560c3f4b5e5f1a28fe6cfa0ee  module/stakeholder/model.php
78e72d7dc7ece13be938641ed3a1df491248ecc9c5f11e3bf0de24c0dd7a0ce0  module/my/control.php
NATIVE
    local stageDir=$root
    if [[ $1 == check || $1 == verify ]]; then stageDir=/tmp; fi
    tmp=$(mktemp -d "$stageDir/.bzt-stage.XXXXXXXX")
    pending=none
    trap cleanup EXIT
    trap 'exit 2' INT TERM HUP
    # PAYLOAD
    for d in bztquery my my/ext my/ext/control common common/ext common/ext/config; do
        absent "$root/$d" || [[ ! -L "$root/$d" && -d "$root/$d" ]] || fail "directory"
    done
    for f in "${files[@]}"; do
        if [[ $1 == check || $1 == install ]]; then
            absent "$root/$f" || fail "expected absent"
        else
            matches "$f" || fail "extension changed"
        fi
    done
    if [[ $1 == install || $1 == check ]]; then
        absent "$root/bztquery" || fail "namespace"
    fi
    case "$1" in
        check) echo "baseline=22.6 extension=absent" ;;
        install)
            pending=install
            for d in bztquery my my/ext my/ext/control common common/ext common/ext/config; do
                if absent "$root/$d"; then
                    mkdir -m 0755 -- "$root/$d"
                    created+=("$d")
                fi
            done
            for f in "${files[@]}"; do
                put "$f"
                changed+=("$f")
                matches "$f" || fail "verification"
            done
            pending=none
            echo "extension=installed"
            ;;
        verify) echo "extension=verified" ;;
        rollback)
            pending=rollback
            for ((i=${#files[@]}-1; i>=0; i--)); do
                f=${files[i]}
                matches "$f" || fail "drift"
                rm -- "$root/$f"
                changed+=("$f")
            done
            rmdir -- "$root/bztquery"
            pending=none
            echo "extension=absent"
            ;;
    esac
}
declare -A hashes=()
declare -a files=() changed=() created=()
main "$@"
