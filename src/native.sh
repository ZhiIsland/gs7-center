set -eu
export SRCBASE="$PWD"
cd router/httpd
cp -a "$PWD" /tmp/httpd
cd /tmp/httpd
ln -s "$SRCBASE/router/common.mak" ../common.mak
cp /src/boot_check.h /src/preferences.h /src/schedule.h /src/traffic.h /src/child_fds.h /src/center_api.h /src/memrun.h /src/package.h /src/async_memory.h /src/ddns_status.h /src/ddns_spec.h /src/ddns_upload.h /src/filter_rules.h /src/smart_files.h /src/ddns_control.h /src/ddns_ipc.h /src/volume_web.h /src/volume_stats.h .
python3 /src/httpd.py
make -j2 web.o httpd.o
make -n httpd |grep -E '^/opt/.*gcc -o httpd ' > /tmp/link
test "$(wc -l </tmp/link)" = 1
bash -e /tmp/link
bin=/opt/openwrt-gcc840_musl.aarch64/bin/aarch64-openwrt-linux-musl
"$bin-strip" httpd
"$bin-readelf" -h httpd | grep AArch64
for v in "$SRCBASE/router/aarch64-musl/target/usr/sbin/httpd" httpd; do
 "$bin-readelf" -d "$v" |grep NEEDED |sed 's/^.*Shared library: //' |sort > /tmp/newdeps
 if [ -e /tmp/olddeps ]; then diff /tmp/olddeps /tmp/newdeps; else cp /tmp/newdeps /tmp/olddeps; fi
done
grep -a -q gs7_center.cgi httpd
grep -a -qF gs7.ddns.v1 httpd
grep -a -q X-GS7-Center httpd
cp httpd /build/httpd

# Build the pinned installer. The upstream client stays outside the image.
openssl="$SRCBASE/router/openssl"
target="$SRCBASE/router/aarch64-musl/target"
"$bin-gcc" -std=c11 -Os -Wall -Wextra -Werror -I/src -I"$openssl/include" \
 -DGS_DDNS_FETCH=1 -I"$SRCBASE/router/zlib" -L"$SRCBASE/router/zlib" -fPIE -pie -Wl,-z,relro,-z,now -o gs7-ddns-install /ddns_install.c -L"$openssl" -lcrypto -lz
"$bin-strip" gs7-ddns-install
"$bin-readelf" -h gs7-ddns-install | grep AArch64
"$bin-readelf" -l gs7-ddns-install | grep -F '[Requesting program interpreter: /lib/ld-musl-aarch64.so.1]'
test -s "$target/lib/ld-musl-aarch64.so.1"
"$bin-readelf" -d gs7-ddns-install | sed -n 's/.*(NEEDED).*\[\([^]]*\)\].*/\1/p' | LC_ALL=C sort >/tmp/installer-deps
printf '%s\n' libc.so libcrypto.so.1.1 libgcc_s.so.1 libz.so.1 | diff - /tmp/installer-deps
while read -r dep; do
 test -s "$target/lib/$dep" || test -s "$target/usr/lib/$dep"
done </tmp/installer-deps
install -m 0644 gs7-ddns-install /build/gs7-ddns-install

"$bin-gcc" -std=c11 -Os -Wall -Wextra -Werror -I/src -DGS_VOLUME_CLI=1 -I"$openssl/include" -L"$openssl" \
 -fPIE -pie -Wl,-z,relro,-z,now -o gs7-volume /volume_probe.c -lcrypto
"$bin-strip" gs7-volume
"$bin-readelf" -h gs7-volume | grep AArch64
"$bin-readelf" -d gs7-volume | sed -n 's/.*(NEEDED).*\[\([^]]*\)\].*/\1/p' | LC_ALL=C sort >/tmp/volume-deps
printf '%s\n' libc.so libcrypto.so.1.1 libgcc_s.so.1 | diff - /tmp/volume-deps
install -m 0644 gs7-volume /build/gs7-volume

# Only the fixed local archive installer is bundled. No resolver or autostart.
"$bin-gcc" -std=c11 -Os -Wall -Wextra -Werror -I/src -I"$openssl/include" -I"$SRCBASE/router/zlib" \
 -L"$SRCBASE/router/zlib" -L"$openssl" -fPIE -pie -Wl,-z,relro,-z,now -o gs7-smart-install /smart_install.c -lcrypto -lz
"$bin-strip" gs7-smart-install
"$bin-readelf" -h gs7-smart-install | grep AArch64
"$bin-readelf" -d gs7-smart-install | sed -n 's/.*(NEEDED).*\[\([^]]*\)\].*/\1/p' | LC_ALL=C sort >/tmp/smart-deps
diff /tmp/installer-deps /tmp/smart-deps
install -m 0644 gs7-smart-install /build/gs7-smart-install

# The trial only accepts synthetic, local queries. Disable standalone cache mode.
"$bin-gcc" -std=c11 -Os -Wall -Wextra -Werror -DGS_SMART_TRIAL_ONLY=1 -I/src -I"$openssl/include" \
 -L"$openssl" -fPIE -pie -Wl,-z,relro,-z,now -o gs7-smart-service /smart_service.c -lcrypto
"$bin-strip" gs7-smart-service
"$bin-readelf" -h gs7-smart-service | grep AArch64
"$bin-readelf" -d gs7-smart-service | sed -n 's/.*(NEEDED).*\[\([^]]*\)\].*/\1/p' | LC_ALL=C sort >/tmp/trial-deps
diff /tmp/volume-deps /tmp/trial-deps
install -m 0644 gs7-smart-service /build/gs7-smart-service
