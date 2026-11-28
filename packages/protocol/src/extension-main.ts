export interface ExtensionContributionSource {
  readonly extensionId: string;
  readonly contributionId: string;
  readonly signal: AbortSignal;
}

export interface MainExtensionContext {
  readonly extensionId: string;
  readonly signal: AbortSignal;
  readonly contributions: {
    register(pointId: string, contributionId: string, value: unknown): void;
  };
}

export interface MainExtensionModule {
  activate(context: MainExtensionContext): void | Promise<void>;
}
