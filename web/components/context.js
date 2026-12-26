'use client';
import { createContext, useContext } from 'react';

/** Everything a view needs: store, state, derived agents/overview, navigation, dialogs, toasts. */
export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);
