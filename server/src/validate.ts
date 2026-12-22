import { ApiError } from './errors.ts'

/** Turns untrusted JSON into a typed value or throws. Every request parameter passes through one. */
export type Validator<T> = (value: unknown) => T
export type Shape = Record<string, Validator<unknown>>
export type Fields<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> }

const bad = () => new ApiError('bad_request')

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Unknown keys are ignored so that newer clients can talk to older servers. */
export const object = <S extends Shape>(shape: S): Validator<Fields<S>> => (value) => {
  if (!isRecord(value)) throw bad()
  const entries = Object.entries(shape).map(([key, parse]) => [key, parse(Object.hasOwn(value, key) ? value[key] : undefined)])
  return Object.fromEntries(entries) as Fields<S>
}

export const optional = <T>(parse: Validator<T>): Validator<T | undefined> => (value) =>
  value === undefined ? undefined : parse(value)

export const nullable = <T>(parse: Validator<T>): Validator<T | null> => (value) =>
  value === null ? null : parse(value)

export const array = <T>(parse: Validator<T>, max: number): Validator<T[]> => (value) => {
  if (!Array.isArray(value)) throw bad()
  if (value.length > max) throw new ApiError('too_large')
  return value.map(parse)
}

export const entries = <T>(key: Validator<string>, parse: Validator<T>, max: number): Validator<[string, T][]> => (value) => {
  if (!isRecord(value)) throw bad()
  const pairs = Object.entries(value)
  if (pairs.length > max) throw new ApiError('too_large')
  return pairs.map(([name, item]) => [key(name), parse(item)])
}

export const string = (pattern: RegExp): Validator<string> => (value) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw bad()
  return value
}

export const oneOf = <T extends string>(...options: T[]): Validator<T> => (value) => {
  const match = options.find((option) => option === value)
  if (match === undefined) throw bad()
  return match
}

export const boolean: Validator<boolean> = (value) => {
  if (typeof value !== 'boolean') throw bad()
  return value
}

export const integer = (min: number, max = Number.MAX_SAFE_INTEGER): Validator<number> => (value) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw bad()
  return value
}

/** Decodes base64url. The round trip rejects padding, foreign alphabets and stray trailing bits. */
export const bytes = (max: number, min = 1): Validator<Buffer> => (value) => {
  if (typeof value !== 'string') throw bad()
  if (value.length > Math.ceil((max * 4) / 3)) throw new ApiError('too_large')
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.length < min || decoded.toString('base64url') !== value) throw bad()
  return decoded
}

/** Fixed-size base64url that stays text, because it is used as a name rather than as data. */
export const random128: Validator<string> = (value) => bytes(16, 16)(value).toString('base64url')

/** Account and device ids. */
export const derivedId = string(/^[0-9A-HJKMNP-TV-Z]{25}$/)
