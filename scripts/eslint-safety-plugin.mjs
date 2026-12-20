const getParamName = (param) => {
  if (!param) return null
  if (param.type === 'Identifier') return param.name
  if (param.type === 'AssignmentPattern') return getParamName(param.left)
  if (param.type === 'TSParameterProperty') return getParamName(param.parameter)
  return null
}

const getMemberName = (node) => {
  if (!node || node.computed) return null
  if (node.key && node.key.type === 'Identifier') return node.key.name
  return null
}

const getStaticFunctionInfo = (node) => {
  if (node.parent && node.parent.type === 'MethodDefinition') {
    const name = getMemberName(node.parent)
    if (!name) return null
    return { kind: 'method', name }
  }
  if (node.type === 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
    return { kind: 'function', name: node.id.name }
  }
  if (
    (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') &&
    node.parent &&
    node.parent.type === 'VariableDeclarator' &&
    node.parent.id &&
    node.parent.id.type === 'Identifier'
  ) {
    return { kind: 'function', name: node.parent.id.name }
  }
  return null
}

const isSelfCall = (node, frame) => {
  if (!frame.name) return false
  const { callee } = node
  if (frame.kind === 'method') {
    return (
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.object.type === 'ThisExpression' &&
      callee.property.type === 'Identifier' &&
      callee.property.name === frame.name
    )
  }
  if (frame.kind === 'function') {
    return callee.type === 'Identifier' && callee.name === frame.name
  }
  return false
}

export const safetyPlugin = {
  meta: {
    name: 'hal-safety',
    version: '1.0.0'
  },
  rules: {
    'no-infinite-self-recursion': {
      meta: {
        type: 'problem',
        docs: {
          description: 'Disallow direct self-recursive calls with identical unmodified arguments'
        },
        schema: [],
        messages: {
          selfRecursion:
            'Potential infinite recursion: "{{name}}" calls itself with identical unmodified arguments.'
        }
      },
      create(context) {
        const stack = []

        const enterFunction = (node) => {
          const info = getStaticFunctionInfo(node)
          if (!info) {
            stack.push({ kind: 'anonymous', name: null, params: [], paramSet: new Set(), mutated: new Set(), mutatedThis: false })
            return
          }
          const rawParams = node.params.map(getParamName)
          const hasOnlyNamedParams = rawParams.every((p) => p !== null)
          const params = hasOnlyNamedParams ? rawParams : []
          stack.push({
            kind: info.kind,
            name: info.name,
            params,
            paramSet: new Set(params),
            mutated: new Set(),
            mutatedThis: false,
            hasOnlyNamedParams
          })
        }

        const exitFunction = () => {
          stack.pop()
        }

        const markMutated = (target) => {
          const frame = stack[stack.length - 1]
          if (!frame || !frame.name) return
          if (target.type === 'Identifier' && frame.paramSet.has(target.name)) {
            frame.mutated.add(target.name)
          }
          if (target.type === 'MemberExpression' && target.object.type === 'ThisExpression') {
            frame.mutatedThis = true
          }
        }

        return {
          FunctionDeclaration: enterFunction,
          'FunctionDeclaration:exit': exitFunction,
          FunctionExpression: enterFunction,
          'FunctionExpression:exit': exitFunction,
          ArrowFunctionExpression: enterFunction,
          'ArrowFunctionExpression:exit': exitFunction,
          AssignmentExpression(node) {
            markMutated(node.left)
          },
          UpdateExpression(node) {
            markMutated(node.argument)
          },
          CallExpression(node) {
            const frame = stack[stack.length - 1]
            if (!frame || !frame.name || !frame.hasOnlyNamedParams) return
            if (!isSelfCall(node, frame)) return
            if (node.arguments.length !== frame.params.length) return

            if (frame.params.length === 0) {
              if (frame.kind === 'method' && !frame.mutatedThis) {
                context.report({
                  node,
                  messageId: 'selfRecursion',
                  data: { name: frame.name }
                })
              }
              return
            }

            const sameArgs = node.arguments.every(
              (arg, i) => arg.type === 'Identifier' && arg.name === frame.params[i]
            )
            if (!sameArgs) return

            const anyParamMutated = frame.params.some((p) => frame.mutated.has(p))
            if (anyParamMutated) return

            context.report({
              node,
              messageId: 'selfRecursion',
              data: { name: frame.name }
            })
          }
        }
      }
    }
  }
}
