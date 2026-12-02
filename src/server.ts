import { createRequire } from 'node:module'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerAll } from './tools/index.js'
import type { ToolCtx } from './tools/define.js'

const NAME = 'vv-db-mcp'
// Версия берётся из package.json (не дублируется). При сборке в бинарник (esbuild
// define __VV_DB_MCP_VERSION__) package.json не читается — его нет в snapshot; в
// standalone-запуске (node dist/cli.js) define нет — читаем package.json рядом с dist/.
declare const __VV_DB_MCP_VERSION__: string | undefined

const require = createRequire(import.meta.url)
const VERSION: string =
  typeof __VV_DB_MCP_VERSION__ === 'string'
    ? __VV_DB_MCP_VERSION__
    : (require('../package.json') as { version: string }).version

/** McpServer с зарегистрированными инструментами (раздел 8.2 ТЗ). */
export function createServer(ctx: ToolCtx): McpServer {
  const server = new McpServer({ name: NAME, version: VERSION })
  registerAll(server, ctx)
  return server
}
