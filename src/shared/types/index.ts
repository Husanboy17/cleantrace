export type ExtensionContext = 'background' | 'sidepanel' | 'content';

export interface ExtensionStatus {
  version: string;
  connectedTabIds: number[];
}
