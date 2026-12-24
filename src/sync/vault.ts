// Photo storage outside the repository, for people whose copy of mySB has it.
import { SyncError } from './github'

export interface Vault {
  /** Every stored photo and when it was uploaded. */
  list(): Promise<Map<string, number>>
  get(name: string): Promise<Blob | undefined>
  /** False if this photo has to be kept somewhere else, for example when storage is full. */
  put(name: string, blob: Blob): Promise<boolean>
  remove(name: string): Promise<void>
}

export class WorkerVault implements Vault {
  constructor(
    private repoId: number,
    /** Makes sure the session is fresh. `again` when the last one was refused. */
    private signIn: (again: boolean) => Promise<unknown>,
    private http: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async send(name = '', init: RequestInit = {}, ok: number[] = []): Promise<Response> {
    await this.signIn(false)
    for (let tries = 0; ; tries++) {
      let res: Response
      try {
        res = await this.http(`/auth/photos/${this.repoId}${name && '/' + encodeURIComponent(name)}`, { cache: 'no-store', ...init })
      } catch {
        throw new SyncError('offline')
      }
      if (res.ok || ok.includes(res.status)) return res
      if (res.status === 401 && tries === 0) {
        await this.signIn(true)
        continue
      }
      if (res.status === 401) throw new SyncError('signed-out')
      if (res.status === 429) throw new SyncError('slow-down', '', 60_000)
      throw new SyncError('failed', `Photo storage answered ${res.status}.`)
    }
  }

  async list() {
    return new Map(((await (await this.send()).json()) as { photos: [string, number][] }).photos)
  }
  async get(name: string) {
    const res = await this.send(name, {}, [400, 404])
    return res.ok ? res.blob() : undefined
  }
  async put(name: string, blob: Blob) {
    return (await this.send(name, { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type } }, [400, 413, 415, 507])).ok
  }
  async remove(name: string) {
    await this.send(name, { method: 'DELETE' })
  }
}
