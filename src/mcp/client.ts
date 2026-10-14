import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { SessionManifest, SessionActivity } from './types'

export async function withPeerClient<T>(
  manifest: SessionManifest,
  callback: (client: Client) => Promise<T>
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

  await client.connect(transport)
  try {
    return await callback(client)
  } finally {
    await client.close()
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
