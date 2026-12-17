import {get} from '../factory';

type ElectionKey = string; // e.g., "sen_18"
type RacialGroupKey = 'white' | 'amin' | 'asian_nhpi' | 'h' | 'b'; // Corresonpding to "pop" column prefixes
type ZoneKey = string;
type CountyFIPS = string; // 5-digit FIPS code as a string

type SeatsResult = {
  dem: number;
  rep: number;
  total: number;
};

type VotesResult = {
  dem: number;
  rep: number;
  total: number;
};

type VoteSharesResult = {
  dem: number;
  rep: number;
};

type CompetitivenessResult = {
  dem_sweep_districts: number[];
  rep_sweep_districts: number[];
  swing_districts: number[];
  contest_dem_vote_shares: number[]; // sorted ascending, one entry per (district, election) pair
  n_districts: number;
  n_elections: number;
};

type CutEdgesResult = {
  cut_count: number;
  unit_type: string;
};

type AssignedUnitsResult = {
  assigned_count: number;
  split_count: number;
  partially_assigned_count: number;
  total_count: number;
  unit_type: string;
  assigned_child_count: number | null;
  total_child_count: number | null;
};

type PopulationDeviationResult = {
  most_populous_district: number;
  least_populous_district: number;
  /** People above (+) or below (−) ideal size; absent from a backend that predates them. */
  most_populous_deviation?: number;
  least_populous_deviation?: number;
  top_to_bottom_deviation: number;
  maximal_absolute_deviation: number;
};

type CountyPiecesInfo = {
  total_pop: number;
  pieces: number;
  name: string;
};

type UnassignedPopulation = {
  unassigned_population: number;
  total_population: number;
};

export interface DocumentEvaluation {
  seats?: Record<ElectionKey, SeatsResult>;
  votes?: Record<ElectionKey, VotesResult>;
  vote_shares?: Record<ElectionKey, VoteSharesResult>;
  efficiency_gap?: Record<ElectionKey, number>;
  mean_median?: Record<ElectionKey, number>;
  partisan_bias?: Record<ElectionKey, number>;
  eguia?: Record<ElectionKey, number>;
  disproportionality?: Record<ElectionKey, number>;
  competitiveness?: CompetitivenessResult;
  county_pieces?: Record<CountyFIPS, CountyPiecesInfo>;
  ideal_population?: number;
  district_county_membership?: Record<string, string[]>; // zone → sorted list of county FIPS geoids
  cut_edges?: CutEdgesResult;
  polsby_popper?: Record<ZoneKey, number>;
  reock?: Record<ZoneKey, number>;
  majority_districts?: Record<RacialGroupKey, number[]>;
  assigned_units?: AssignedUnitsResult;
  unassigned_population?: UnassignedPopulation;
  population_deviation?: PopulationDeviationResult;
  contiguous?: Record<string, boolean>;
}

export type MetricFailure = {
  key: string;
  error: string;
};

export type MetricsEnvelope = {
  payload_version: number;
  metrics: DocumentEvaluation;
  failed: MetricFailure[];
};

/** Shared React Query key for a plan's evaluation; build keys through this. */
export const EVALUATION_QUERY_PREFIX = ['evaluation'] as const;
export const evaluationQueryKey = (publicId?: string | number | null) =>
  [...EVALUATION_QUERY_PREFIX, publicId] as const;

export const getEvaluation = async (document_id?: string) => {
  if (!document_id) {
    return {
      ok: false,
      error: {
        detail: 'No document ID provided',
      },
    } as const;
  }

  return await get<MetricsEnvelope>(`document/${document_id}/evaluation`)({});
};
