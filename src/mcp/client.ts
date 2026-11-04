import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import {
  SessionManifest,
  SessionActivity,
  SessionDirectory,
  SessionActiveCommand,
  SessionCommandResult
} from './types'

export async function withPeerClient<T>(
  manifest: SessionManifest,
  callback: (client: Client) => Promise<T>,
  timeoutMs = 5000
): Promise<T> {
  const client = new Client(
    { name: 'hal-peer-client', version: '1.0.0' },
    { capabilities: {} }
  )

  const baseUrl = manifest.url || `http://127.0.0.1:${manifest.port}`
  const transport = new SSEClientTransport(new URL(`${baseUrl}/sse`), {
    eventSourceInit: {
      headers: { Authorization: `Bearer ${manifest.token}` }
    },
    requestInit: {
      headers: { Authorization: `Bearer ${manifest.token}` }
    }
  })

  let timer: NodeJS.Timeout | null = null
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout connecting to peer session ${manifest.id}`))
    }, timeoutMs)
  })

  try {
    return await Promise.race([
      (async () => {
        await client.connect(transport)
        return await callback(client)
      })(),
      timeoutPromise
    ])
  } finally {
    if (timer) clearTimeout(timer)
    await client.close().catch(() => {})
  }
}

export async function queryPeerInfo(manifest: SessionManifest): Promise<Record<string, unknown>> {
  return withPeerClient(manifest, async (client) => {
    const result = await client.callTool({
      name: 'get_session_info',
      arguments: {}
    })
    const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '{}'
    return JSON.parse(text)
  })
}

export async function queryPeerActivity(manifest: SessionManifest): Promise<SessionActivity> {
  return withPeerClient(manifest, async (client) => {
    const result = await client.callTool({
      name: 'get_session_activity',
      arguments: {}
    })
    const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '{}'
    return JSON.parse(text)
  })
}

export async function queryPeerDirectory(manifest: SessionManifest): Promise<SessionDirectory> {
  return withPeerClient(manifest, async (client) => {
    try {
      const result = await client.callTool({
        name: 'get_session_directory',
        arguments: {}
      })
      const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '{}'
      return JSON.parse(text)
    } catch {
      const result = await client.callTool({
        name: 'get_session_activity',
        arguments: {}
      })
      const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '{}'
      const parsed = JSON.parse(text)
      return { id: manifest.id, cwd: parsed.cwd }
    }
  })
}

export async function queryPeerActiveCommand(manifest: SessionManifest): Promise<SessionActiveCommand> {
  return withPeerClient(manifest, async (client) => {
    try {
      const result = await client.callTool({
        name: 'get_active_command',
        arguments: {}
      })
      const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '{}'
      return JSON.parse(text)
    } catch {
      const result = await client.callTool({
        name: 'get_session_activity',
        arguments: {}
      })
      const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '{}'
      const parsed = JSON.parse(text)
      return { id: manifest.id, status: parsed.status, activeCommand: parsed.activeCommand }
    }
  })
}

export async function queryPeerHistory(manifest: SessionManifest, limit = 10): Promise<Array<Record<string, unknown>>> {
  return withPeerClient(manifest, async (client) => {
    const result = await client.callTool({
      name: 'get_session_history',
      arguments: { limit }
    })
    const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '[]'
    return JSON.parse(text)
  })
}

export async function executePeerCommand(
  manifest: SessionManifest,
  command: string
): Promise<SessionCommandResult> {
  return withPeerClient(manifest, async (client) => {
    const result = await client.callTool({
      name: 'execute_command',
      arguments: { command }
    })
    const text = (result.content as Array<{ type: string, text: string }>)[0]?.text || '{}'
    return JSON.parse(text)
  })
}
