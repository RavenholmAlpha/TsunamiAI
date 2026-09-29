# Run Tsunami in an isolated environment

Use an isolated environment to limit the files, credentials, processes, and network services that generated commands can access or affect.

You can isolate the complete Tsunami process or keep Tsunami on the host and route selected tools into an isolated environment.

## Choose an isolation method

| Method | Where Tsunami runs | What is isolated | Credential handling | Best for |
|---|---|---|---|---|
| Plain Docker | Container | Tsunami, built-in tools, `!` commands, and extensions | Credentials passed into the container | A straightforward local container boundary |
| Docker Sandboxes | Managed sandbox | Tsunami, built-in tools, `!` commands, and extensions | Provider credentials remain on the host and are substituted by the proxy | Managed local isolation without exposing the real provider key |
| OpenShell | Local or remote sandbox | Tsunami, built-in tools, `!` commands, and extensions | Policy-controlled credentials and inference routing | Filesystem, process, network, and credential policies |
| Gondolin extension | Host | Built-in tools and `!` commands | Stored Tsunami credentials remain on the host, but commands inherit host environment variables | A local micro-VM for tool execution while retaining the host interface |

The method changes where extensions run. When the complete Tsunami process runs inside an isolated environment, its extensions run there too. When host Tsunami delegates built-in tools through Gondolin, other extension tools still run on the host unless they also delegate their work.

## Decide what Tsunami can access

An isolated process can still affect resources you expose to it:

- A read-write host mount lets Tsunami modify those host files.
- Mounting `~/.tsunami/agent` exposes your Tsunami credentials, settings, extensions, and sessions.
- Environment variables passed into a container are available to processes inside it.
- Network access may allow code or tool output to leave the environment.
- Tool-only isolation does not constrain the host Tsunami process or extension tools that do not use the isolated backend.

Expose only the working folder, credentials, and network destinations needed for the task. Use read-only mounts or copy files into and out of the environment when you do not want writes to affect the host.

## Run Tsunami in plain Docker

Plain Docker provides the simplest whole-process container boundary.

### Build the image

Create `Dockerfile.tsunami`:

```dockerfile
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates git ripgrep \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g --ignore-scripts @tsunami/coding-agent

WORKDIR /workspace
ENTRYPOINT ["tsunami"]
```

Build it from the directory containing the file:

```bash
docker build -t tsunami-sandbox -f Dockerfile.tsunami .
```

### Start Tsunami

From the working folder you want Tsunami to access, run:

```bash
docker run --rm -it \
  -e ANTHROPIC_API_KEY \
  -v "$PWD:/workspace" \
  -v tsunami-agent-home:/root/.tsunami/agent \
  tsunami-sandbox
```

Replace `ANTHROPIC_API_KEY` with the credential required by your provider. The named `tsunami-agent-home` volume keeps container-local settings, credentials, and sessions between runs.

Do not mount the host's `~/.tsunami/agent` unless the container should have access to your host Tsunami configuration and credentials.

### Verify the workspace

Inside Tsunami, run:

```text
!pwd
```

The command should report `/workspace`. Changes under `/workspace` write through to the mounted host folder. Remove the bind mount or use a read-only mount when that is not acceptable.

## Run Tsunami with Docker Sandboxes

[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) runs the complete Tsunami process inside a managed sandbox. Its proxy can keep the real provider credential on the host and substitute it when requests leave the sandbox.

Configure credentials before creating the sandbox. Do not run `/login` inside the sandbox because that writes a real credential into it.

### Use a Claude Pro or Max token

Generate the token with `claude setup-token` on a machine with Claude Code. If an `anthropic` secret is already configured, remove it first so the proxy does not add an API-key header alongside the bearer token:

```bash
sbx secret rm anthropic

sbx secret set-custom \
  --host api.anthropic.com \
  --env ANTHROPIC_OAUTH_TOKEN \
  --placeholder 'sk-ant-oat01-{rand}'
```

`sbx secret set-custom` reads the real token from standard input. The sandbox receives an OAuth-shaped placeholder, which the proxy replaces only for requests to the configured host.

For an Anthropic API key, use `sbx secret set anthropic` instead.

### Start Tsunami

Run this from the working folder you want mounted:

```bash
sbx run --kit "docker.io/sbx/tsunami-kit:latest" tsunami
```

For an existing sandbox, run Tsunami non-interactively with:

```bash
sbx exec <sandbox-name> -- tsunami -p "list the failing tests"
```

See the [Tsunami kit documentation](https://github.com/docker/sbx-kits-contrib/tree/main/tsunami) for other providers, troubleshooting, and image pinning.

## Run Tsunami with OpenShell

[NVIDIA OpenShell](https://docs.nvidia.com/openshell/about/overview) provides local or remote sandboxes with filesystem, process, network, credential, and inference policies.

### Select a gateway

Every sandbox requires an active gateway:

```bash
openshell gateway add <gateway-url> --name <name>
openshell gateway select <name>
```

### Create the sandbox

```bash
openshell sandbox create --name tsunami-sandbox --from tsunami -- tsunami
```

Tsunami, its built-in tools, `!` commands, and extension tools run inside the OpenShell boundary.

### Transfer files to a remote sandbox

A remote gateway does not bind-mount your host working folder. Clone the repository inside the sandbox or transfer files explicitly:

```bash
openshell sandbox upload tsunami-sandbox ./working-folder /workspace
openshell sandbox download tsunami-sandbox /workspace/working-folder ./working-folder-out
```

OpenShell inference routing can keep raw model credentials outside the sandbox. When configured, point Tsunami at the corresponding OpenAI-compatible or Anthropic-compatible endpoint exposed by the gateway.

## Route tools through Gondolin

[Gondolin](https://github.com/earendil-works/gondolin) is a local Linux micro-VM. Its example extension keeps the Tsunami process and file-based provider credentials on the host while routing the built-in tools and user `!` commands into the VM.

Commands inside the VM inherit the host process environment. Provider keys supplied through environment variables can therefore be visible inside the VM. Do not use this pattern as a credential boundary unless you remove sensitive variables or change the extension's environment handling.

Gondolin requires Node.js 23.6 or newer and QEMU installed through your operating-system package manager.

### Install the extension

From a Tsunami source checkout:

```bash
mkdir -p ~/.tsunami/agent/extensions
cp -R packages/coding-agent/examples/extensions/gondolin ~/.tsunami/agent/extensions/gondolin
cd ~/.tsunami/agent/extensions/gondolin
npm install --ignore-scripts
```

### Start Tsunami

Run Tsunami from the working folder you want mounted:

```bash
cd /path/to/working-folder
tsunami -e ~/.tsunami/agent/extensions/gondolin
```

The extension mounts the host working folder at `/workspace` in the VM and overrides `read`, `write`, `edit`, `bash`, `grep`, `find`, and `ls`. File changes under `/workspace` write through to the host.

Other extension tools still run on the host unless they explicitly delegate their operations. Review the [Gondolin example](../examples/extensions/gondolin/) before adding tools that could bypass the VM boundary.
