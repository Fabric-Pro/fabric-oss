# Fabric Portal - .NET Aspire Orchestration

This directory contains the Aspire 17.0.0 orchestration layer for the Fabric Portal polyglot agent architecture.

## Overview

.NET Aspire provides unified orchestration for all services in the Fabric Portal stack:
- **TypeScript Agents** (LangGraph)
- **Python Agents** (LangGraph)
- **C# Agents** (Microsoft Agent Framework)
- **Next.js Web Application**
- **Infrastructure Services** (PostgreSQL, Redis, Qdrant, Temporal, MinIO)

## Prerequisites

1. **.NET 10 SDK**
   ```bash
   dotnet --version
   ```

2. **Aspire CLI 17.0.0** for the local dashboard, developer control plane, and MCP tool discovery. Install the [Aspire CLI bundle](https://aspire.dev/get-started/install-cli/) or use the .NET global tool:
   ```bash
   # For a new global tool installation
   dotnet tool install --global Aspire.Cli --version 17.0.0
   # For an existing global tool installation
   dotnet tool update --global Aspire.Cli --version 17.0.0
   aspire --version
   ```

3. **Docker Desktop** (for containers)
   ```bash
   docker --version
   ```

4. **Node.js 22+** with pnpm
   ```bash
   node --version
   pnpm --version
   ```

## Quick Start

Run the commands in this section from the repository root.

### 1. Configure Environment

Copy the example configuration.
```bash
cp aspire/Fabric.AppHost/appsettings.Development.json.example aspire/Fabric.AppHost/appsettings.Development.json
```

Edit `aspire/Fabric.AppHost/appsettings.Development.json` with your settings.
```json
{
  "Parameters": {
    "postgres-password": "your-secure-password",
    "minio-root-user": "minioadmin",
    "minio-root-password": "your-secure-password"
  }
}
```

**Important**: Never commit `appsettings.Development.json` to version control!

### 2. Install Dependencies

```bash
dotnet restore aspire/Fabric.AppHost/Fabric.AppHost.csproj
```

### 3. Run the Application

**Recommended: Use Native Aspire CLI**

```bash
# Start all services with MCP discovery
aspire run
```

Press Ctrl+C to stop the AppHost. Persistent infrastructure containers keep running.

**Alternative: Use Convenience Script**

```bash
# From repository root
./aspire.sh run
```

### Other Commands

```bash
./aspire.sh status      # Show container status
./aspire.sh restart     # Restart all services
./aspire.sh down        # Cleanup orphaned containers (rarely needed)
./aspire.sh dashboard   # Open Aspire Dashboard
./aspire.sh clean       # Remove all containers, volumes, and networks (destructive!)
```

For detailed usage, see the [Aspire CLI usage guide](../docs/ASPIRE_USAGE.md).

This single command starts:

**Infrastructure Services (Docker Containers)**
- ✅ PostgreSQL database (port 5432)
- ✅ Redis cache (see the `cache` resource endpoint in the Aspire dashboard for the assigned host port)
- ✅ Qdrant vector database (port 6333, 6334)
- ✅ Temporal server (port 7233, 8233)
- ✅ Temporal UI (port 8233)
- ✅ MinIO storage (port 9000, 9001)
- ✅ Prometheus metrics (port 9090)
- ✅ Grafana dashboards (port 3100)
- ✅ Jaeger tracing (port 16686, 4318, 4317)
- ✅ Node Exporter metrics (port 9100)

**LangGraph Agents (Docker Containers)**
- ✅ Document Generator Agent (port 8124) - TypeScript LangGraph agent
- ✅ Project Document Generator Agent (port 8125) - TypeScript LangGraph agent

**Application Services (Native Processes)**
- ✅ Next.js Web Application (port 3000)
- ✅ Temporal Worker

**Management Interfaces**
- ✅ Aspire Dashboard (https://localhost:17134)

### 4. Access the Application

- **Web App**: http://localhost:3001
- **Aspire Dashboard**: https://localhost:17134 *(No authentication required in development)*
  - The `web` resource exposes a child `web-browser-logs` resource through the experimental `Aspire.Hosting.Browsers` integration. Use **Open tracked browser** to launch a Chromium tab whose console logs, errors, and network events stream into the dashboard alongside server-side OTLP. Requires a Chromium-based browser (Edge or Chrome) installed locally.
- **Document Generator**: http://localhost:8124/health
- **Project Document Generator**: http://localhost:8125/health
- **Temporal UI**: http://localhost:8233
- **MinIO Console**: http://localhost:9001
- **Prometheus**: http://localhost:9090
- **Grafana**: http://localhost:3100 (admin/admin)
- **Jaeger UI**: http://localhost:16686
- **Node Exporter**: http://localhost:9100/metrics

## Project Structure

```
aspire/
├── Fabric.AppHost/              # Main orchestration project
│   ├── Program.cs              # Service configuration
│   ├── appsettings.json        # Base configuration
│   ├── appsettings.Development.json  # Local dev settings (gitignored)
│   └── Properties/
│       └── launchSettings.json # Launch profiles
│
├── Fabric.ServiceDefaults/      # Shared service configuration
│   ├── Extensions.cs           # Service defaults (telemetry, health checks)
│   └── Fabric.ServiceDefaults.csproj
│
└── Fabric.sln                   # Solution file
```

## Service Discovery

Aspire automatically injects environment variables for service discovery:

### Format
```bash
# Connection strings
ConnectionStrings__<resource-name>=<connection-string>

# Service URLs
services__<service-name>__http__0=http://localhost:<port>
services__<service-name>__https__0=https://localhost:<port>

# Direct endpoint variables
<SERVICE_NAME>_HTTP=http://localhost:<port>
<SERVICE_NAME>_HTTPS=https://localhost:<port>
```

### Example
When the web app references the document-generator agent:
```bash
ConnectionStrings__fabric_db="Host=localhost;Port=5432;Database=fabric;..."
services__document_generator__http__0="http://localhost:8124"
DOCUMENT_GENERATOR_HTTP="http://localhost:8124"
```

## Health Checks

All services expose health check endpoints:
- **Infrastructure**: Automatic health checks via Aspire
- **Agents**: Custom `/health` endpoints
- **Web App**: `/health` endpoint

View health status in the Aspire Dashboard at https://localhost:17134

## Observability

### Aspire Dashboard

The Aspire Dashboard (https://localhost:17134) provides:
- **Console Logs**: Real-time logs from all services
- **Structured Logs**: Searchable, filterable logs
- **Traces**: Distributed tracing across services
- **Metrics**: Performance metrics and resource usage

**Authentication**: Disabled in development mode (`appsettings.Development.json` sets `Dashboard.Frontend.AuthMode` to `Unsecured`). No token required!

## Development Workflow

### Fast Startup (Non-Blocking Architecture)

The web application starts **immediately** without waiting for agent services:

**Startup Timeline:**
1. **0-2s**: Infrastructure services start (PostgreSQL, Redis, Qdrant, Temporal)
2. **2-3s**: ✅ **Web app is ready** at http://localhost:3001
3. **3-30s**: Agents start in parallel (install dependencies, compile, start servers)

**Key Benefits:**
- Fast iteration during development
- No waiting for agent dependencies to initialize
- Agents become available asynchronously
- Web app handles agent unavailability gracefully

**How It Works:**
- Agents are registered **lazily** when the CopilotKit endpoint is called
- No blocking operations during agent adapter initialization
- Health checks are performed at request time, not startup
- UI shows loading states and error messages when agents aren't ready

See [Non-Blocking Agent Startup Architecture](../docs/architecture/NON_BLOCKING_AGENT_STARTUP.md) for details.

### Hot Reload
All services support hot reload:
- TypeScript agents: Automatic reload on file changes
- Python agents: Automatic reload with `--reload` flag
- C# agents: Hot reload with `dotnet watch`
- Next.js: Fast Refresh

### Debugging
1. Start Aspire: `aspire run`
2. Attach debugger to specific service
3. Set breakpoints in your IDE
4. Debug as normal

### Viewing Logs
- **Aspire Dashboard**: https://localhost:17134 > Resources > [Service] > Logs
- **Terminal**: View logs in the Aspire terminal output

## Troubleshooting

### Run One Fabric Stack at a Time

The infrastructure containers use `ContainerLifetime.Persistent`, so they keep
running after the AppHost stops. Their data volumes have fixed names (for
example `fabric-postgres-data`, `fabric-redis-data`, `fabric-qdrant-data` and
`fabric-minio-data`), so every checkout of this repository uses the same
volumes, while container names get a per-checkout suffix such as
`postgres-1a2b3c4d`.

Starting the AppHost from a second checkout while the first checkout's
containers are still up mounts the same volumes into a second set of
containers. Two Postgres servers on one data directory can leave the database
unable to start (`PANIC: could not locate a valid checkpoint record`). Before
switching checkouts, stop the other stack's containers:

```bash
# Infrastructure containers from any checkout
docker ps --format '{{.Names}}' | grep -E '^(postgres|cache|qdrant|minio|temporal)-'

# Stop every container with the other checkout's suffix
docker stop $(docker ps -q --filter name=-<suffix>)
```

### Reset the Local Qdrant Volume

The local Qdrant pin is 1.20.3. A single-node Qdrant upgrade cannot skip minor
versions, so check which version last ran on your `fabric-qdrant-data` volume
(`docker ps -a --filter volume=fabric-qdrant-data --format '{{.Image}}'`). A
volume last used by 1.19.x, or by 1.20.x no newer than 1.20.3, opens in place;
nothing to do. Otherwise either step it through each minor version in between,
or reset it. Reset it as well when you cannot tell which version last wrote it:
the command lists no container, or lists several images, as it can after you
switched checkouts. A reset deletes local vectors; these commands leave
PostgreSQL, object storage and repository configuration intact.

Stop the AppHost and any separately started local Temporal worker, then remove
only the containers using the Qdrant volume and the volume itself:

```bash
docker ps -aq --filter volume=fabric-qdrant-data | xargs -r docker rm -f
docker volume rm fabric-qdrant-data
./aspire.sh run
```

After restarting, rebuild project document vectors with **Project settings →
Retrieval → Re-chunk now**, then confirm **Re-chunk**. For each indexed repository,
choose **Full re-index** in its project repository integration settings and
confirm it; **Update index** only processes changed files and does not restore
an empty vector store. Re-upload any local chat or library/workspace documents
whose vectors you still need. The sparse backfill cannot recreate deleted dense
vectors.

### Resource Shows FailedToStart on a Slow Machine

Aspire retries a timed-out create request and checks whether the
resource was created before marking it `FailedToStart`. If startup still times
out, raise the orchestrator's limits (time-span values, at most ten minutes)
through configuration or environment variables:

```bash
export DcpPublisher__KubernetesApiTimeout=00:01:30           # default 00:00:40
export DcpPublisher__KubernetesCreateRecoveryTimeout=00:04:00 # default 00:02:00
```

### Port Already in Use
```bash
# Find process using port
lsof -i :3001  # macOS/Linux
netstat -ano | findstr :3001  # Windows

# Kill process
kill -9 <PID>  # macOS/Linux
taskkill /PID <PID> /F  # Windows
```

### Database Connection Failed
```bash
# Check if Postgres is running
docker ps | grep postgres

# Restart Postgres
docker restart <container-id>
```

### Agent Not Responding
```bash
# Check agent health
curl http://localhost:8124/health

# View logs in Aspire Dashboard
# Navigate to https://localhost:17134 > Resources > document-generator > Logs
```

## Documentation

For detailed documentation, see:
- [Aspire Usage Guide](../docs/ASPIRE_USAGE.md)
- [Deployment Guide](../docs/deployment.md)
- [Agent System](../docs/agent-system.md)

## Support

For issues or questions:
1. Check the [Troubleshooting Guide](../docs/ASPIRE_USAGE.md#troubleshooting)
2. View logs in Aspire Dashboard
3. Check service health endpoints
4. Review documentation in `/docs`

