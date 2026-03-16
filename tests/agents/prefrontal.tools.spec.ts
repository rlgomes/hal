import { test, expect } from 'vitest'
import { PrefrontalCortex } from '../../src/agents/prefrontal/prefrontal'

test(`PrefrontalCortex.identifyTools identifies expected tools`,
  async () => {
    const cortex = new PrefrontalCortex(null) 
    let tools = await cortex.identifyTools('list files in /tmp')
    expect(tools).toContain('ls')
    tools = await cortex.identifyTools('change /tmp/foo.txt to be readable by anyone')
    expect(tools).toContain('chmod')
  })
