import type { AssetInfo } from '../../lib/assets';
import type { SwapFailure, SwapOffer } from '../../wallet/types';
import { createFlow, type Flow } from './flow';

/** The form as filled in: two asset ids and the amount as typed. */
export interface SwapDraft {
  from: string;
  to: string;
  amount: string;
}

export interface SwapReviewed {
  from: AssetInfo;
  to: AssetInfo;
  offer: SwapOffer;
}

export const { FlowProvider: SwapFlowProvider, useFlow: useSwapFlow } = createFlow<SwapDraft, SwapReviewed, SwapFailure>('swap');
export type SwapFlowResult = NonNullable<Flow<SwapDraft, SwapReviewed, SwapFailure>['result']>;
