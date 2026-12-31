// 极简 Node 内置模块类型声明（只为 src/capability/ccswitch.ts 动态读取本机 CC Switch 数据库用；
// 仓库不装 @types/node，这里只声明实际用到的几个函数/类，范围故意收窄）。

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: string): string
}

declare module 'node:os' {
  export function homedir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
}

declare module 'node:sqlite' {
  export interface StatementSync {
    all(...params: unknown[]): unknown[]
  }
  export class DatabaseSync {
    constructor(path: string, options?: { readOnly?: boolean })
    prepare(sql: string): StatementSync
    close(): void
  }
}
