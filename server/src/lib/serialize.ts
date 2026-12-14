import type {
  StageDto,
  UserPublic,
  UserRef,
  UserType,
} from '../types.js';

export interface UserRow {
  id: string;
  username: string;
  name: string;
  short_name: string;
  email: string | null;
  password_hash?: string | null;
  type: string;
  title: string | null;
  avatar_color: string | null;
  created_at: string;
}

export interface StageRow {
  id: string;
  stage_key: string;
  name: string;
  sort_order: number;
  start_date: string | null;
  end_date: string | null;
}

export function toUserRef(row: Pick<UserRow, 'id' | 'name' | 'short_name'>): UserRef {
  return { id: row.id, name: row.name, shortName: row.short_name };
}

export function toUserPublic(row: UserRow): UserPublic {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    shortName: row.short_name,
    email: row.email,
    type: (row.type === 'agent' ? 'agent' : 'human') as UserType,
    title: row.title,
    avatarColor: row.avatar_color,
    createdAt: row.created_at,
  };
}

export function toStage(row: StageRow): StageDto {
  return {
    id: row.id,
    key: row.stage_key,
    name: row.name,
    order: row.sort_order,
    startDate: row.start_date,
    endDate: row.end_date,
  };
}

/** Parse a JSON text column, falling back instead of throwing on bad data. */
export function readJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
