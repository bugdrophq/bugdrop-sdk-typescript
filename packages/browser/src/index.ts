import { initialize, type BugDropBrowserOptions, type BugDropController } from './loader.js';

export { BugDropController } from './loader.js';
export type { BugDropPresentation } from './widget-presentation.generated.js';
export type {
  BugDropBrowserOptions,
  BugDropTheme,
  BugDropPosition,
  SubmissionTokenProvider,
} from './loader.js';

export class BugDrop {
  static init(options: BugDropBrowserOptions): BugDropController {
    return initialize(options, 'classic');
  }
}

export {
  createAnonymousTokenProvider,
  createCustomerPolicyTokenProvider,
  type TokenProviderOptions,
} from './token-provider.js';

export type * from './widget-rich.generated.js';
