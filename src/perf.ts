import { performance } from 'perf_hooks'
import chalk from 'chalk'

export function Measure(name?: string) {
  return function (target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    const originalMethod = descriptor.value
    const label = name || propertyKey

    descriptor.value = function (...args: any[]) {
      // Only measure if --debug is present or process.env.DEBUG is set
      const isDebug = process.argv.includes('--debug') || !!process.env.DEBUG || (this as any)?.options?.debug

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
            console.log(chalk.gray(`--- PERF: [${target.constructor.name}.${label}] completed in ${(end - start).toFixed(2)}ms ---`))
          }
        }
        return wrappedGenerator()
      }
      // Handle Promise
      else if (result && typeof result.then === 'function') {
        return result.finally(() => {
          const end = performance.now()
          console.log(chalk.gray(`--- PERF: [${target.constructor.name}.${label}] completed in ${(end - start).toFixed(2)}ms ---`))
        })
      }

      // Handle Sync
      const end = performance.now()
      console.log(chalk.gray(`--- PERF: [${target.constructor.name}.${label}] completed in ${(end - start).toFixed(2)}ms ---`))
      return result
    }

    return descriptor
  }
}
