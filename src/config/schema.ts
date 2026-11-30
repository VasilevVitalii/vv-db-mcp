import { z } from 'zod'

const nameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)
const descriptionSchema = z.string()
const connectTimeoutSchema = z.number().int().min(0)
const portSchema = z.number().int().min(1).max(65535)
const userSchema = z.string()
const passwordSchema = z.string()

const mssqlAuthSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mssql'), user: userSchema, password: passwordSchema }),
  z.strictObject({ kind: z.literal('ntlm'), domain: z.string(), user: userSchema, password: passwordSchema }),
])

const mssqlConn = z.strictObject({
  kind: z.literal('mssql'),
  name: nameSchema,
  description: descriptionSchema.optional(),
  server: z.string(),
  port: portSchema.optional(),
  database: z.string().optional(),
  auth: mssqlAuthSchema,
  trustServerCertificate: z.boolean().optional(),
  encrypt: z.boolean().optional(),
  ca: z.string().optional(),
  connectTimeout: connectTimeoutSchema.optional(),
})

const pgConn = z.strictObject({
  kind: z.literal('pg'),
  name: nameSchema,
  description: descriptionSchema.optional(),
  host: z.string(),
  port: portSchema.optional(),
  database: z.string(),
  user: userSchema,
  password: passwordSchema,
  ssl: z
    .union([
      z.boolean(),
      z.strictObject({
        ca: z.string().optional(),
        trustServerCertificate: z.boolean().optional(),
      }),
    ])
    .optional(),
  connectTimeout: connectTimeoutSchema.optional(),
})

const oraConn = z.strictObject({
  kind: z.literal('ora'),
  name: nameSchema,
  description: descriptionSchema.optional(),
  host: z.string(),
  port: portSchema.optional(),
  service: z.string(),
  user: userSchema,
  password: passwordSchema,
  privilege: z
    .enum(['SYSDBA', 'SYSOPER', 'SYSASM', 'SYSBACKUP', 'SYSDG', 'SYSKM', 'SYSRAC'] as const)
    .optional(),
  connectTimeout: connectTimeoutSchema.optional(),
  queueTimeout: connectTimeoutSchema.optional(),
  poolMin: z.number().int().min(0).optional(),
  poolMax: z.number().int().min(1).optional(),
  poolIncrement: z.number().int().min(0).optional(),
})

const fbConn = z.strictObject({
  kind: z.literal('fb'),
  name: nameSchema,
  description: descriptionSchema.optional(),
  host: z.string(),
  port: portSchema.optional(),
  database: z.string(),
  user: userSchema,
  password: passwordSchema,
  charset: z.enum(['UTF8', 'WIN1251'] as const).optional(),
  numericMode: z.enum(['lossy', 'safe', 'string'] as const).optional(),
  connectTimeout: connectTimeoutSchema.optional(),
})

export const connectionSchema = z.discriminatedUnion('kind', [mssqlConn, pgConn, oraConn, fbConn])
export type TConnection = z.infer<typeof connectionSchema>

export const configSchema = z.strictObject({
  connections: z.array(connectionSchema).min(1),
})
export type TConfig = z.infer<typeof configSchema>
