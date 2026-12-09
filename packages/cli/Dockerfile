FROM alpine AS base

ARG BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=${BUN_RUNTIME_TRANSPILER_CACHE_PATH}
RUN apk add --no-cache libgcc libstdc++ ripgrep

FROM base AS build-amd64
COPY dist/cli-linux-x64-baseline-musl/bin/vulkara /usr/local/bin/vulkara

FROM base AS build-arm64
COPY dist/cli-linux-arm64-musl/bin/vulkara /usr/local/bin/vulkara

ARG TARGETARCH
FROM build-${TARGETARCH}
RUN ln -s vulkara /usr/local/bin/vulkara2 && vulkara --version && vulkara2 --version
ENTRYPOINT ["opencode"]
