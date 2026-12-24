FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
COPY go.mod main.go main_test.go ./
RUN go test ./...
ARG TARGETARCH
ARG REVISION=development
RUN CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" go build -trimpath -ldflags="-s -w -X main.revision=$REVISION" -o /workspace .

FROM scratch
COPY --from=build /workspace /workspace
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/workspace"]
