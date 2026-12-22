import type { SendDraft, SendReview } from '../../wallet/types';
import { createFlow } from './flow';

/** `new-account-minimum`: a new account needs more than was to be sent. */
export const { FlowProvider: SendFlowProvider, useFlow: useSendFlow } = createFlow<SendDraft, SendReview, 'new-account-minimum'>('send');
