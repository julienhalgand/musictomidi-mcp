import * as z from 'zod';

// Copied from openapi.json (components.schemas.MidiJobRequest, SeparationJobRequest and the
// parameters of GET /v1/jobs): names, types, enums, bounds, defaults and descriptions.
// Defaults are documentation only (meta): an option that is not sent keeps its default on the API.

/** integer with no bounds, as in the OpenAPI (zod adds the safe-integer bounds otherwise). */
function integer() {
  return z.number().int().meta({ minimum: undefined, maximum: undefined });
}

/** pattern ^uploads/ written as in the OpenAPI. */
function fileKey() {
  return z.string().regex(/^uploads\//).meta({ pattern: '^uploads/' });
}

const filePath = z.string().min(1).describe('Absolute path of the local audio file to send.');

/** Header IdempotencyKey of POST /v1/jobs (components.parameters.IdempotencyKey). */
const idempotencyKey = z
  .string()
  .min(8)
  .max(255)
  .describe(
    'Opaque string (8-255 chars). The same value with the same body returns the same job and is never billed twice.',
  )
  .optional();

export const MIDI_MODELS = [
  'v1',
  'v2',
  'v3',
  'multitrack_transformer',
  'vocal_transformer',
  'drums_to_midi',
  'multitrack',
] as const;

export const MIDI_STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'] as const;

export const SEPARATION_STEMS = [...MIDI_STEMS, 'instrumental', 'backing'] as const;

const midiOptions = z.strictObject({
  noteThreshold: z.number().min(0).max(1).meta({ default: 0.65 }).optional(),
  splitThreshold: z.number().min(0).max(1).meta({ default: 0.25 }).optional(),
  minimumNoteDuration: z.number().min(0).max(500).meta({ default: 30 }).optional(),
  minimumPitch: z.number().min(0).max(3000).meta({ default: 30 }).optional(),
  maximumPitch: z.number().min(0).max(12000).meta({ default: 3000 }).optional(),
  energyTolerance: z.number().int().min(0).max(100).meta({ default: 11 }).optional(),
  noteBias: z.number().min(-2).max(2).meta({ description: 'v3 and multitrack only' }).optional(),
  minNoteMs: z
    .number()
    .min(0)
    .max(500)
    .meta({ default: 30, description: 'Minimum note duration in ms (0: keep all notes; drums are never removed)' })
    .optional(),
  quantization: z
    .enum(['grid', 'follow', 'none', 'legacy'])
    .meta({
      default: 'follow',
      description:
        'grid: on the beats, constant tempo; follow: tempo map in sync with the audio; none: notes as played; legacy: former quantization (v1 and v2)',
    })
    .optional(),
  quantizeStrength: z
    .number()
    .min(0)
    .max(1)
    .meta({ default: 1, description: '0: notes as played, 1: notes on the grid' })
    .optional(),
  detectBPM: z
    .boolean()
    .meta({ default: true, description: 'false: no tempo nor meter detection (no quantization, no bpm in the results)' })
    .optional(),
  timingGrid: integer().meta({ default: 4, description: 'v1 and v2 only (legacy quantization)' }).optional(),
  durationGrid: integer().meta({ default: 8, description: 'v1 and v2 only (legacy quantization)' }).optional(),
  isolate: z
    .boolean()
    .meta({
      default: false,
      description:
        'vocal_transformer and drums_to_midi only: separate the voice or the drums first (its audio is returned in stemUrl); the separation price (1 credit per 30 s) is added',
    })
    .optional(),
  enhanced: z
    .boolean()
    .meta({
      default: false,
      description:
        'vocal_transformer only, with isolate true (not with device cpu): the voice is separated by a vocal model instead; the vocal separation price (3 credits per 60 s) is added instead',
    })
    .optional(),
  device: z
    .enum(['cpu', 'gpu'])
    .meta({
      default: 'gpu',
      description: 'multitrack_transformer and vocal_transformer only; cpu runs without a shared GPU (never waits for one)',
    })
    .optional(),
});

export const convertToMidiInput = z.strictObject({
  file_path: filePath,
  model: z
    .enum(MIDI_MODELS)
    .describe(
      'v3 is GPU-only; vocal_transformer converts the singing voice; drums_to_midi converts a drum track to MIDI on channel 10; multitrack separates stems then converts each one',
    ),
  startSeconds: z
    .number()
    .min(0)
    .describe(
      'Selection start (seconds of the file), with endSeconds: only the selection is converted and paid; tempo, meter and key are measured on the whole file',
    )
    .optional(),
  endSeconds: z
    .number()
    .gt(0)
    .describe('Selection end, after startSeconds; past the end of the file, the selection stops at the end')
    .optional(),
  tempoKey: fileKey()
    .describe(
      'fileKey of the full mix (your account) when the file is a mix of separated stems: tempo, meter and key are measured on it',
    )
    .optional(),
  options: midiOptions.optional(),
  'Idempotency-Key': idempotencyKey,
  stems: z.array(z.enum(MIDI_STEMS)).describe('multitrack only').optional(),
});

export const separateStemsInput = z.strictObject({
  file_path: filePath,
  model: z.literal('separation'),
  startSeconds: z
    .number()
    .min(0)
    .describe(
      'Selection start, with endSeconds: only the selection is separated and paid; the stems are returned over the whole file (silence outside the selection)',
    )
    .optional(),
  endSeconds: z.number().gt(0).describe('Selection end, after startSeconds').optional(),
  stems: z
    .array(z.enum(SEPARATION_STEMS))
    .describe(
      'Default: all stems of the model. instrumental: the song without the voice; backing: the song without the other stems you list (keep at least one stem of the model out of the list)',
    )
    .optional(),
  formats: z
    .array(z.enum(['flac', 'mp3']))
    .min(1)
    .meta({ default: ['flac'], description: 'flac (url) and/or mp3 320 kbit/s (mp3Url); ["mp3"] alone returns no url' })
    .optional(),
  'Idempotency-Key': idempotencyKey,
  mp3: z
    .boolean()
    .meta({ default: false, description: 'Also return an MP3 320 kbit/s per stem (karaoke use)' })
    .optional(),
});

export const getJobInput = z.strictObject({
  job_id: z
    .string()
    .min(1)
    .describe('jobId returned by musictomidi_convert_to_midi, musictomidi_separate_stems or musictomidi_list_jobs.'),
  wait_seconds: z
    .number()
    .min(0)
    .max(50)
    .default(0)
    .describe('Seconds to wait for a final status (done, failed or expired), polling every 3 seconds. 0: a single request.'),
});

export const listJobsInput = z.strictObject({
  offset: z.number().int().min(0).meta({ default: 0, maximum: undefined }).optional(),
  limit: z.number().int().min(1).max(1000).meta({ default: 1000 }).optional(),
});

export const getAccountInput = z.strictObject({});

export const downloadResultInput = z.strictObject({
  job_id: z.string().min(1).describe('jobId of a done job.'),
  output_dir: z.string().min(1).describe('Absolute path of the local folder to write the result files to.'),
});
