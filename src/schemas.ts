import * as z from 'zod';

// Names, types, enums, bounds and defaults copied from openapi.json (MidiJobRequest,
// SeparationJobRequest, IdempotencyKey and the parameters of GET /v1/jobs).
// tempoKey and options.timingGrid are left out, by decision of the owner of the API.
// Descriptions written from the OpenAPI, the page https://musictomidi.com/developers and the behaviour
// of the API. A setting description has one form: the models it is for, its effect, its bounds, its default.
// Defaults are documentation only (meta): a setting that is not sent keeps its default on the API.

/** integer with no bounds, as in the OpenAPI (zod adds the safe-integer bounds otherwise). */
function integer() {
  return z.number().int().meta({ minimum: undefined, maximum: undefined });
}

/** Start of a setting description: the models the setting is for. */
const ALL_MODELS = 'All models.';
const V1_V2 = 'v1 and v2 (accepted and ignored by the other models).';

const filePath = z
  .string()
  .min(1)
  .describe(
    'Absolute path of the local file to send: audio (mp3, wav, ogg, opus, flac, m4a, aac, aiff…) or video (mp4, mov, webm, mkv, avi…, its audio track is used). Limits: 4 GB (a larger file is refused before it is sent), and 2 hours of audio (a longer audio makes the job fail with audio_too_long).',
  );

const idempotencyKey = z
  .string()
  .min(8)
  .max(255)
  .describe(
    'Optional. A code of your choice (8 to 255 characters) that protects against starting the same job twice. Call again with the same code, the same file and the same parameters, for example after a network error: the job already started is returned, the file is not sent again and nothing is billed twice. Use a new code for each new job. After a restart of this server, or 24 hours after the first call, the same code is refused (idempotency_conflict) instead of returning the job: no second job is started.',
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

const midiOptions = z
  .strictObject({
    noteThreshold: z.number().min(0).max(1).meta({ default: 0.65, description:
        `${V1_V2} Minimum amplitude of a note to be considered a note. 0 to 1. Default: 0.65.` }).optional(),
    splitThreshold: z.number().min(0).max(1).meta({ default: 0.25, description:
        `${V1_V2} Minimum amplitude of a note to be considered a new note. 0 to 1. Default: 0.25.` }).optional(),
    minimumNoteDuration: z.number().min(0).max(500).meta({ default: 30, description:
        `${V1_V2} Minimum duration of a note, in milliseconds, applied while the notes are created; minNoteMs is applied after it. 0 to 500. Default: 30.` }).optional(),
    minimumPitch: z.number().min(0).max(3000).meta({ default: 30, description:
        `${V1_V2} Minimum allowed frequency, in hertz. 0 to 3000. Default: 30.` }).optional(),
    maximumPitch: z.number().min(0).max(12000).meta({ default: 3000, description:
        `${V1_V2} Maximum allowed frequency, in hertz. 0 to 12000. Default: 3000.` }).optional(),
    energyTolerance: z.number().int().min(0).max(100).meta({ default: 11, description:
        `${V1_V2} Tolerance of a note to remain on, in frames (a frame is about 11.6 ms). Integer, 0 to 100. Default: 11.` }).optional(),
    noteBias: z.number().min(-2).max(2).meta({ description:
        'v3 and multitrack (refused for the other models). -2 gives fewer wrong notes but also fewer real ones, +2 more real notes but also more wrong ones. -2 to 2. Default: 0.' }).optional(),
    minNoteMs: z.number().min(0).max(500).meta({ default: 30, description:
        `${ALL_MODELS} Minimum duration of a note, in milliseconds: shorter notes are removed (0 keeps all notes; drum notes are never removed). On v1 and v2 it is applied after minimumNoteDuration. 0 to 500. Default: 30.` }).optional(),
    quantization: z.enum(['grid', 'follow', 'none', 'legacy']).meta({ default: 'follow', description:
        `${ALL_MODELS} grid: notes on the beats, constant tempo. follow: tempo map in sync with the audio. none: notes as played. legacy: the former quantization of v1 and v2, set with durationGrid (on the other models, same result as none). Default: follow.` }).optional(),
    quantizeStrength: z.number().min(0).max(1).meta({ default: 1, description:
        `${ALL_MODELS} 0: notes as played, 1: notes on the grid. 0 to 1. Default: 1.` }).optional(),
    detectBPM: z.boolean().meta({ default: true, description:
        `${ALL_MODELS} false: no tempo nor meter detection (no quantization, no bpm in the results). Default: true.` }).optional(),
    durationGrid: integer().meta({ default: 8, description:
        'v1 and v2 (refused for the other models), with quantization legacy only. Note starts and ends are rounded to 1/N of a beat: 2 for eighth notes, 4 for sixteenth notes, 8 for thirty-second notes, 0 for no rounding. Integer. Default: 8.' }).optional(),
    isolate: z.boolean().meta({ default: false, description:
        'vocal_transformer and drums_to_midi (refused for the other models). true: the voice or the drums are first separated from the song, and that separated audio comes back in stemUrl. Adds the price of the separation entry of musictomidi_get_prices. Default: false.' }).optional(),
    enhanced: z.boolean().meta({ default: false, description:
        'vocal_transformer with isolate true and without device cpu (refused otherwise). true: the voice is separated by a model specialized in the voice. The price added is then the audio_separation_vocal entry of musictomidi_get_prices, instead of the separation entry. Default: false.' }).optional(),
    device: z.enum(['cpu', 'gpu']).meta({ default: 'gpu', description:
        'multitrack_transformer and vocal_transformer (refused for the other models). gpu: runs on a GPU shared by all users, and waits when all are busy. cpu: never waits for a GPU. Default: gpu.' }).optional(),
  })
  .describe(
    'Conversion settings. A setting not sent keeps its default.',
  );

export const convertToMidiInput = z.strictObject({
  file_path: filePath,
  model: z
    .enum(MIDI_MODELS)
    .describe(
      'v1: Basic Pitch, one track, no drum track. v2: Basic Pitch architecture retrained, bigger, fewer wrong notes, one track, no drum track. v3: for full mixes, one MIDI track per instrument found, no drum track. multitrack_transformer: one transformer writes every instrument of the mix at once, no separation (dense arrangements). vocal_transformer: MIDI of the singing voice. drums_to_midi: one MIDI drum track on channel 10 (drums alone, or a song with options.isolate). multitrack: separates the stems listed in stems (vocals, drums, bass, guitar, piano, other), then converts each one with a model trained for that instrument, one track per stem; the separated stems come back too, in FLAC. Prices: musictomidi_get_prices.',
    ),
  startSeconds: z
    .number()
    .min(0)
    .describe(
      'Start of the audio selection, in seconds from the start of the file. Sent with endSeconds: only the selection is converted and paid; tempo, meter and key are still measured on the whole file. A selection that starts after the end of the file makes the job fail (invalid_request).',
    )
    .optional(),
  endSeconds: z
    .number()
    .gt(0)
    .describe('End of the audio selection, in seconds, after startSeconds. Past the end of the file, the selection stops at the end of the file.')
    .optional(),
  options: midiOptions.optional(),
  'Idempotency-Key': idempotencyKey,
  stems: z
    .array(z.enum(MIDI_STEMS))
    .describe(
      'multitrack (refused for the other models). Stems to separate from the audio, each one then converted to MIDI: vocals, drums, bass, guitar, piano, other. Not sent: all six.',
    )
    .optional(),
});

export const separateStemsInput = z.strictObject({
  file_path: filePath,
  model: z.literal('separation').describe('Always separation. Price: the separation entry of musictomidi_get_prices.'),
  startSeconds: z
    .number()
    .min(0)
    .describe(
      'Start of the audio selection, in seconds from the start of the file. Sent with endSeconds: only the selection is separated and paid; the stems still cover the whole file, with silence outside the selection.',
    )
    .optional(),
  endSeconds: z.number().gt(0).describe('End of the audio selection, in seconds, after startSeconds.').optional(),
  stems: z
    .array(z.enum(SEPARATION_STEMS))
    .describe(
      'Stems to return. Not sent: vocals, drums, bass, guitar, piano and other. instrumental: the song without the voice. backing: the song without the other stems of the list (leave at least one of vocals, drums, bass, guitar, piano, other out of the list).',
    )
    .optional(),
  formats: z
    .array(z.enum(['flac', 'mp3']))
    .min(1)
    .meta({ default: ['flac'], description:
        'Audio formats of each stem: flac (returned in url) and/or mp3 at 320 kbit/s (returned in mp3Url). ["mp3"] alone returns no FLAC. Default: ["flac"].' })
    .optional(),
  'Idempotency-Key': idempotencyKey,
  mp3: z
    .boolean()
    .meta({ default: false, description:
        'true: the same as adding mp3 to formats. Default: false.' })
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
    .describe('Seconds to wait for the end of the job (done, failed or expired), checking every 3 seconds. 0: check once. 0 to 50. Default: 0.'),
});

export const listJobsInput = z.strictObject({
  offset: z
    .number()
    .int()
    .min(0)
    .meta({ default: 0, maximum: undefined, description:
        'Number of jobs to skip, newest first. Integer, 0 or more. Default: 0.' })
    .optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .meta({ default: 1000, description:
        'Number of jobs to return. In the answer, more is true when older jobs remain: ask the next page with offset + limit. Integer, 1 to 1000. Default: 1000.' })
    .optional(),
});

export const getAccountInput = z.strictObject({});

export const getPricesInput = z.strictObject({});

export const downloadResultInput = z.strictObject({
  job_id: z.string().min(1).describe('jobId of a job whose status is done.'),
  output_dir: z
    .string()
    .min(1)
    .describe('Absolute path of the local folder to write the files to. Created if missing.'),
});
