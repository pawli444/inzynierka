import { QueryClient } from '@tanstack/react-query';
import axios from 'axios';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      retry: (failures, error) =>
        failures < 1 && !(axios.isAxiosError(error) && (error.response?.status ?? 500) < 500),
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  },
});
