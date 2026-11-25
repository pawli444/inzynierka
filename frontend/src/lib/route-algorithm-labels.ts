import type { RouteAlgorithm } from '@nutriplan/contracts';

export const routeAlgorithmLabels: Record<RouteAlgorithm, string> = {
  NEAREST_NEIGHBOR: 'Najbliższy sąsiad',
  NEAREST_NEIGHBOR_MULTI_START: 'Najbliższy sąsiad z wieloma startami',
  NEAREST_NEIGHBOR_2OPT: 'Najbliższy sąsiad z poprawą 2-opt',
};
