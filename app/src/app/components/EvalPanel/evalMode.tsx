'use client';
import {createContext, useContext} from 'react';
import {
  FTV_DEFAULT_MEASURE,
  FTV_DEFAULT_THRESHOLD_PERCENT,
  FTV_MEASURE_LABELS,
  FTV_THRESHOLD_PERCENTS,
  type FtvMeasure,
} from './freedomToVote';

/**
 * How the evaluation components lay themselves out: `screen` is the interactive
 * panel beside the map, `report` is the document meant for paper. The text is the
 * same in both; only layout pieces (sections, tables, controls, the map) differ.
 */
export type EvalMode = 'screen' | 'report';

const EvalModeContext = createContext<EvalMode>('screen');

export const EvalModeProvider = EvalModeContext.Provider;

export const useIsReport = (): boolean => useContext(EvalModeContext) === 'report';

/**
 * The evaluation's selectors and the choices each offers, in the order a selector
 * lists them. The option type, the check on a report link and the selectors' items
 * all come from these lists. `ftvThresholdPercent` is in percent of the seats, and
 * `competitiveBand` in points either side of 50-50.
 */
export const EVAL_OPTION_VALUES = {
  countyShowMode: ['all', 'unforced'],
  electionShowMode: ['all', 'ftv-only'],
  pov: ['dem', 'rep'],
  ftvMeasure: Object.keys(FTV_MEASURE_LABELS) as FtvMeasure[],
  ftvThresholdPercent: FTV_THRESHOLD_PERCENTS.map(String),
  competitiveBand: ['2', '3', '5', '7', '10'],
} as const;

/**
 * The reader's choices in the evaluation's selectors. They live above the sections
 * so that exporting a report can carry them along: the report has no selectors and
 * shows what was selected at the moment of export.
 */
export type EvalOptions = {
  [K in keyof typeof EVAL_OPTION_VALUES]: (typeof EVAL_OPTION_VALUES)[K][number];
};

export const DEFAULT_EVAL_OPTIONS: EvalOptions = {
  countyShowMode: 'unforced',
  electionShowMode: 'all',
  pov: 'dem',
  ftvMeasure: FTV_DEFAULT_MEASURE,
  ftvThresholdPercent: String(FTV_DEFAULT_THRESHOLD_PERCENT),
  competitiveBand: '3',
};

/** Options from a report link's query string; anything missing or unknown falls back to the default. */
export const evalOptionsFromParams = (params: {
  get: (key: string) => string | null;
}): EvalOptions => {
  const options: Record<string, string> = {...DEFAULT_EVAL_OPTIONS};
  for (const key of Object.keys(EVAL_OPTION_VALUES) as (keyof EvalOptions)[]) {
    const value = params.get(key);
    if (value !== null && (EVAL_OPTION_VALUES[key] as readonly string[]).includes(value)) {
      options[key] = value;
    }
  }
  return options as unknown as EvalOptions;
};

export const evalOptionsToQuery = (options: EvalOptions): string =>
  new URLSearchParams({...options}).toString();

interface EvalOptionsContextValue {
  options: EvalOptions;
  setOption: <K extends keyof EvalOptions>(key: K, value: EvalOptions[K]) => void;
}

const EvalOptionsContext = createContext<EvalOptionsContextValue>({
  options: DEFAULT_EVAL_OPTIONS,
  setOption: () => {},
});

export const EvalOptionsProvider = EvalOptionsContext.Provider;

/** One selector's value and its setter, like `useState`. */
export const useEvalOption = <K extends keyof EvalOptions>(
  key: K
): [EvalOptions[K], (value: EvalOptions[K]) => void] => {
  const {options, setOption} = useContext(EvalOptionsContext);
  return [options[key], value => setOption(key, value)];
};
