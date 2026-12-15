# Agent instructions

<!-- image opencode_metadata v0.4.0 -->

## Agent

OpenCode is installed as `opencode`. The agent server autostarts on port 4096 inside the sandbox; the host publishes it on 127.0.0.1. Provider endpoints and model catalogs are allowed separately through the image network rules.

## Tools

### dotnet

The .NET SDK 10.0.101 is installed under /usr/share/dotnet; `dotnet` is on PATH. Run `dotnet restore`, `dotnet build` and `dotnet test` as usual — NuGet restore needs the nuget.org network group. Telemetry is disabled.
