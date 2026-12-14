import { checkExhaustive } from '@m31a/core';
import { useCallback, useReducer } from 'react';
import type { ConfirmationRequest } from '../types.js';

type ConfirmationRequestWrapper = {
  prompt: React.ReactNode;
  onConfirm: (confirmed: boolean) => void;
  defaultToNo?: boolean;
};

type ConfirmationRequestAction =
  | { type: 'add'; request: ConfirmationRequestWrapper }
  | { type: 'remove'; request: ConfirmationRequestWrapper };

function confirmationRequestsReducer(
  state: ConfirmationRequestWrapper[],
  action: ConfirmationRequestAction,
): ConfirmationRequestWrapper[] {
  switch (action.type) {
    case 'add':
      return [...state, action.request];
    case 'remove':
      return state.filter((r) => r !== action.request);
    default:
      checkExhaustive(action);
  }
}

export const useConfirmUpdateRequests = () => {
  const [confirmUpdateRequests, dispatchConfirmUpdateRequests] = useReducer(
    confirmationRequestsReducer,
    [],
  );
  const addConfirmUpdateRequest = useCallback(
    (original: ConfirmationRequest) => {
      const wrappedRequest: ConfirmationRequestWrapper = {
        prompt: original.prompt,
        ...(original.defaultToNo ? { defaultToNo: true } : {}),
        onConfirm: (confirmed: boolean) => {
          // Remove it from the outstanding list of requests by identity.
          dispatchConfirmUpdateRequests({
            type: 'remove',
            request: wrappedRequest,
          });
          original.onConfirm(confirmed);
        },
      };
      dispatchConfirmUpdateRequests({
        type: 'add',
        request: wrappedRequest,
      });
    },
    [dispatchConfirmUpdateRequests],
  );
  return {
    addConfirmUpdateRequest,
    confirmUpdateRequests,
    dispatchConfirmUpdateRequests,
  };
};
