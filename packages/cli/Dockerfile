FROM alpine AS base

ARG BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=${BUN_RUNTIME_TRANSPILER_CACHE_PATH}
# bash: the shell tool prefers it and falls back to busybox ash, whose syntax differs from what the agent writes.
# git: the vcs tools invoke it directly.
# libgcc/libstdc++: required by the PTY native module.
RUN apk add --no-cache bash git libgcc libstdc++ ripgrep
# One volume keeps every XDG root, so a single mount survives recreation.
ENV XDG_DATA_HOME=/data/data \
    XDG_CONFIG_HOME=/data/config \
    XDG_CACHE_HOME=/data/cache \
    XDG_STATE_HOME=/data/state

FROM base AS build-amd64
COPY dist/cli-linux-x64-baseline-musl/bin/vulkara /usr/local/bin/vulkara

FROM base AS build-arm64
COPY dist/cli-linux-arm64-musl/bin/vulkara /usr/local/bin/vulkara

ARG TARGETARCH
FROM build-${TARGETARCH}
RUN ln -s vulkara /usr/local/bin/vulkara2 && vulkara --version && vulkara2 --version
# serve binds 127.0.0.1 unless told otherwise, and picks a random port without --port.
ENTRYPOINT ["vulkara"]
CMD ["serve", "--hostname", "0.0.0.0", "--port", "4096"]
