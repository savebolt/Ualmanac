#!/bin/bash
# Jalankan AppImage di display virtual.
set -u
export DISPLAY=:99
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
export GDK_BACKEND=x11
export LIBGL_ALWAYS_SOFTWARE=1
export HOME=/root

mkdir -p /opt/leads && cp /pkg/LeADS_0.2.0_amd64.AppImage /opt/leads/ && chmod +x /opt/leads/*.AppImage

Xvfb :99 -screen 0 1440x900x24 -nolisten tcp &
XVFB_PID=$!
sleep 2

dbus-run-session -- /opt/leads/LeADS_0.2.0_amd64.AppImage > /tmp/appimage.log 2>&1 &
APP_PID=$!

for i in 1 2 3 4 5 6; do
    sleep 5
    kill -0 "$APP_PID" 2>/dev/null || { echo "!! AppImage exited at t=$((i*5))s"; break; }
    echo "-- t=$((i*5))s alive"
done

xwininfo -root -tree 2>/dev/null | grep -E '1100x740|AppImage|app' | head -5 || true
import -window root /out/appimage-shot.png 2>/dev/null && echo "screenshot saved"

echo "== log =="
cat /tmp/appimage.log | head -30

kill -0 "$APP_PID" 2>/dev/null && echo "AppImage STILL RUNNING" || echo "AppImage not running"
kill "$APP_PID" "$XVFB_PID" 2>/dev/null
exit 0
