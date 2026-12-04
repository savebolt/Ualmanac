#!/bin/bash
# Smoke test: jalankan LeADS di display virtual, ambil screenshot berkala.
set -u

export DISPLAY=:99
# WebKitGTK di container tanpa GPU: matikan compositing dan renderer dmabuf,
# kalau tidak proses render bisa crash / layar kosong.
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export GDK_BACKEND=x11
export LIBGL_ALWAYS_SOFTWARE=1
export HOME=/root

echo "== install .deb =="
dpkg -i /pkg/LeADS_0.2.0_amd64.deb 2>&1 | tail -5

echo "== binary =="
file /usr/bin/app

echo "== start Xvfb =="
Xvfb :99 -screen 0 1440x900x24 -nolisten tcp &
XVFB_PID=$!
sleep 2
xdpyinfo | head -6

echo "== launch app =="
dbus-run-session -- /usr/bin/app > /tmp/app.log 2>&1 &
APP_PID=$!

for i in 1 2 3 4 5 6; do
    sleep 5
    if ! kill -0 "$APP_PID" 2>/dev/null; then
        echo "!! app exited early at t=${i}0s"
        break
    fi
    echo "-- t=$((i*5))s alive; windows:"
    xwininfo -root -tree 2>/dev/null | grep -E '^\s+0x' | head -5 || true
    import -window root "/tmp/shot-$i.png" 2>/dev/null && echo "   shot-$i.png saved"
done

echo "== app log =="
cat /tmp/app.log

echo "== final state =="
kill -0 "$APP_PID" 2>/dev/null && echo "app STILL RUNNING" || echo "app not running"
cp -a /tmp/shot-*.png /out/ 2>/dev/null || true
cp -a /tmp/app.log /out/ 2>/dev/null || true
kill "$APP_PID" 2>/dev/null
kill "$XVFB_PID" 2>/dev/null
exit 0
