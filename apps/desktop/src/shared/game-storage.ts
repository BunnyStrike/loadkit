export interface GameStorageLocation {
  id: string;
  label: string;
  path: string;
  status: 'available' | 'missing' | 'changed' | 'read-only' | 'unavailable';
  freeBytes: number | null;
}
export interface GameStorageState {
  selected: GameStorageLocation;
  remembered: boolean;
  choices: GameStorageLocation[];
}
export interface GameStorageApi {
  get(): Promise<GameStorageState>;
  select(id: string): Promise<GameStorageState>;
  browse(): Promise<GameStorageState>;
}
