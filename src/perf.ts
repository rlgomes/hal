import { performance } from 'perf_hooks'
import chalk from 'chalk'

export function logPerf(text: string, durationMs: number) {
  if (!process.env.DEBUG) return
  let formattedText = text
  if (formattedText.length > 60) {
    formattedText = formattedText.substring(0, 57) + '...'
  } else {
    formattedText = formattedText.padEnd(60, ' ')
  }
  console.log(`${chalk.blue(formattedText)} ${chalk.green(durationMs.toFixed(2) + 'ms')}`)
}

export function Measure(name?: string) {
  return function (target: object, propertyKey: string, descriptor: PropertyDescriptor) {
    const originalMethod = descriptor.value
    const label = name || propertyKey

    descriptor.value = function (...args: unknown[]) {
      // Only measure if process.env.DEBUG is set
      const isDebug = !!process.env.DEBUG

      if (!isDebug) {
        return originalMethod.apply(this, args)
      }

      const start = performance.now()
      const result = originalMethod.apply(this, args)

      // Handle AsyncGenerator
      if (result && typeof result[Symbol.asyncIterator] === 'function') {
        async function* wrappedGenerator() {
          try {
            yield* result
          } finally {
            const end = performance.now()
            logPerf(`--- PERF: [${target.constructor.name}.${label}]`, end - start)
          }
        }
        return wrappedGenerator()
      }

      // Handle Promise
      else if (result && typeof result.then === 'function') {
        return result.finally(() => {
          const end = performance.now()
          logPerf(`--- PERF: [${target.constructor.name}.${label}]`, end - start)
        })
      }

      // Handle Sync
      const end = performance.now()
      logPerf(`--- PERF: [${target.constructor.name}.${label}]`, end - start)
      return result
    }

    return descriptor
  }
}
