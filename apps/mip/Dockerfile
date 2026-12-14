# syntax=docker/dockerfile:1
# Build context is apps/mip:  docker build --platform linux/amd64 -t mip-local apps/mip

FROM --platform=linux/amd64 mcr.microsoft.com/dotnet/sdk:10.0-noble AS build
WORKDIR /src
COPY Mip.csproj Directory.Build.props ./
RUN dotnet restore Mip.csproj -r linux-x64
COPY *.cs ./
RUN dotnet publish Mip.csproj -c Release -r linux-x64 --no-self-contained --no-restore -o /app

FROM --platform=linux/amd64 mcr.microsoft.com/dotnet/aspnet:10.0-noble AS runtime
# Native libraries the MIP File SDK links against on Ubuntu 24.04.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libgsf-1-114 libgmime-3.0-0t64 libsecret-1-0 libcurl4t64 libssl3t64 libuuid1 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app ./
ENV ASPNETCORE_URLS=http://0.0.0.0:8080 \
    DOTNET_EnableDiagnostics=0 \
    DOTNET_gcServer=0
COPY --chmod=0755 entrypoint.sh /usr/local/bin/entrypoint.sh
# The entrypoint starts as root only to add Cloudflare's CA to the trust store, then runs the app as the base
# image's unprivileged `app` user.
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
