#!/bin/sh
# Cloudflare intercepts the container's HTTPS egress to enforce MipDecryptor.allowedHosts, and mounts the CA that
# re-signs it only at run time. Trust it when it is there (it is not under a local docker run), then drop to `app`.
set -eu
ca=/etc/cloudflare/certs/cloudflare-containers-ca.crt
if [ -f "$ca" ]; then
  cp "$ca" /usr/local/share/ca-certificates/cloudflare-containers-ca.crt
  update-ca-certificates >/dev/null
fi
exec setpriv --reuid=app --regid=app --init-groups --inh-caps=-all dotnet /app/Mip.dll
