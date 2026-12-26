import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import multer from 'multer';
import { getDatabase } from '../db';
import {
  requireDeviceOrUserAuth,
  requireUserAuth,
  requireOrgMember
} from '../middleware/auth';
import {
  asyncHandler,
  createSignedAudioToken,
  isValidUuid,
  verifySignedAudioToken
} from '../utils/security';
import { aiAnalyzer } from '../services/ai-analyzer.service';
import {
  createSupabaseSignedUrl,
  downloadFromSupabaseStorage,
  getSupabaseConfig,
  isSupabaseStorageEnabled,
  uploadToSupabaseStorage
} from '../services/supabase.service';
import { CallEvent } from '@teletrack/shared-types';

export const callRecordingRouter = Router();

const UPLOADS_DIR = path.resolve(
  process.env.UPLOADS_DIR || path.join(process.cwd(), 'uploads', 'recordings')
);
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const ALLOWED_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.ogg', '.amr', '.webm', '.3gp']);
const ALLOWED_MIME_PREFIXES = ['audio/', 'video/webm', 'application/octet-stream'];

const MIME_BY_EXT: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.amr': 'audio/amr',
  '.webm': 'audio/webm',
  '.3gp': 'audio/3gpp'
};

function safeCleanupFile(filePath?: string) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // best-effort cleanup
  }
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const ext = ALLOWED_EXTENSIONS.has(rawExt) ? rawExt : '.wav';
    const name = `rec_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    cb(null, name);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB max
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mimeOk = ALLOWED_MIME_PREFIXES.some(p => (file.mimetype || '').toLowerCase().startsWith(p));
    if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
      cb(new Error(`Unsupported audio file extension: ${ext}`));
      return;
    }
    if (!mimeOk) {
      cb(new Error(`Unsupported audio MIME type: ${file.mimetype}`));
      return;
    }
    cb(null, true);
  }
});

/**
 * POST /api/v1/call-recordings/upload
 * Authenticated device or org user uploads an audio recording tied to a call.
 * Stores in Supabase private Storage bucket when configured, else local disk.
 */
callRecordingRouter.post(
  '/upload',
  requireDeviceOrUserAuth,
  upload.single('recording'),
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const orgId = req.device?.organizationId || req.organizationId!;
    const { callId, sourceCallId, phoneNumber, durationSeconds } = req.body;
    const db = getDatabase();
    const uploadedPath = req.file?.path;

    let targetCall: CallEvent | null = null;
    if (callId && isValidUuid(String(callId))) {
      targetCall = await db.getCallEventById(orgId, String(callId));
    }

    if (!targetCall && (sourceCallId || phoneNumber)) {
      const recent = await db.getCallEvents(orgId, { pageSize: 50 });
      targetCall =
        recent.data.find(
          c =>
            (sourceCallId && c.sourceCallId === sourceCallId) ||
            (phoneNumber && (c.rawPhoneNumber === phoneNumber || c.displayPhoneNumber === phoneNumber))
        ) || null;
    }

    if (!targetCall) {
      safeCleanupFile(uploadedPath);
      res.status(404).json({ error: 'Not Found', message: 'Matching call event could not be found' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'Bad Request', message: 'Recording file field "recording" is required' });
      return;
    }

    // Rename file deterministically inside UPLOADS_DIR for lookup & analysis
    const ext = path.extname(req.file.filename).toLowerCase() || '.wav';
    const canonicalName = `call_${targetCall.id}${ext}`;
    const canonicalPath = path.join(UPLOADS_DIR, canonicalName);
    if (path.resolve(canonicalPath).startsWith(UPLOADS_DIR + path.sep)) {
      fs.renameSync(req.file.path, canonicalPath);
    }

    const parsedDur = durationSeconds ? Number.parseInt(String(durationSeconds), 10) : NaN;
    const recordingDuration =
      Number.isFinite(parsedDur) && parsedDur >= 0 ? parsedDur : targetCall.durationSeconds;

    const aiAnalysis = await aiAnalyzer.analyzeCall(targetCall, canonicalPath);
    const recordingUrl = `/api/v1/call-recordings/${targetCall.id}/audio`;
    let recordingStoragePath: string | undefined;
    let signedAudioUrl: string;
    let storageBackend: 'supabase' | 'local' = 'local';

    if (isSupabaseStorageEnabled()) {
      const { recordingsBucket } = getSupabaseConfig();
      const objectPath = `${orgId}/${targetCall.id}${ext}`;
      const buffer = fs.readFileSync(canonicalPath);
      const contentType = MIME_BY_EXT[ext] || req.file.mimetype || 'audio/wav';
      const uploadRes = await uploadToSupabaseStorage(recordingsBucket, objectPath, buffer, contentType);
      if (uploadRes.ok && uploadRes.path) {
        recordingStoragePath = uploadRes.path;
        storageBackend = 'supabase';
        safeCleanupFile(canonicalPath);
        const supaSigned = await createSupabaseSignedUrl(recordingsBucket, uploadRes.path, 300);
        signedAudioUrl =
          supaSigned || `${recordingUrl}?token=${encodeURIComponent(createSignedAudioToken(targetCall.id, orgId, 300))}`;
      } else {
        const signedAudioToken = createSignedAudioToken(targetCall.id, orgId, 300);
        signedAudioUrl = `${recordingUrl}?token=${encodeURIComponent(signedAudioToken)}`;
      }
    } else {
      const signedAudioToken = createSignedAudioToken(targetCall.id, orgId, 300);
      signedAudioUrl = `${recordingUrl}?token=${encodeURIComponent(signedAudioToken)}`;
    }

    const updatedCall = await db.updateCallEventRecording(orgId, targetCall.id, {
      recordingUrl,
      recordingStoragePath,
      durationSeconds: recordingDuration,
      fileSize: req.file.size,
      aiAnalysis
    });

    res.status(201).json({
      success: true,
      callId: targetCall.id,
      storage: storageBackend,
      recordingUrl,
      recordingStoragePath,
      signedAudioUrl,
      aiAnalysis,
      call: updatedCall
    });
  })
);

/**
 * GET /api/v1/call-recordings/:callId/audio-url
 * Mint a short-lived signed URL (Supabase Storage or local HMAC token) for HTML5 <audio>.
 */
callRecordingRouter.get(
  '/:callId/audio-url',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    if (!isValidUuid(callId)) {
      res.status(400).json({ error: 'Bad Request', message: 'Invalid callId format' });
      return;
    }

    const db = getDatabase();
    const call = await db.getCallEventById(req.organizationId!, callId);
    if (!call) {
      res.status(404).json({ error: 'Not Found', message: 'Call not found' });
      return;
    }

    if (call.recordingStoragePath && isSupabaseStorageEnabled()) {
      const { recordingsBucket } = getSupabaseConfig();
      const supaSigned = await createSupabaseSignedUrl(recordingsBucket, call.recordingStoragePath, 300);
      if (supaSigned) {
        res.json({ success: true, storage: 'supabase', audioUrl: supaSigned, expiresInSeconds: 300 });
        return;
      }
    }

    const token = createSignedAudioToken(callId, req.organizationId!, 300);
    const audioUrl = `/api/v1/call-recordings/${callId}/audio?token=${encodeURIComponent(token)}`;
    res.json({ success: true, storage: 'local', audioUrl, expiresInSeconds: 300 });
  })
);

function findRecordingFile(callId: string): string | null {
  if (!isValidUuid(callId) || !fs.existsSync(UPLOADS_DIR)) return null;
  for (const ext of ALLOWED_EXTENSIONS) {
    const candidate = path.join(UPLOADS_DIR, `call_${callId}${ext}`);
    const resolved = path.resolve(candidate);
    if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
      return resolved;
    }
  }
  return null;
}

/**
 * GET /api/v1/call-recordings/:callId/audio
 * Stream real recording with HTTP 206 Partial Content support (or redirect to Supabase signed URL).
 */
callRecordingRouter.get(
  '/:callId/audio',
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    if (!isValidUuid(callId)) {
      res.status(400).json({ error: 'Bad Request', message: 'Invalid callId format' });
      return;
    }

    let orgId: string | null = null;
    const signedToken = typeof req.query.token === 'string' ? req.query.token : '';
    if (signedToken) {
      const verified = verifySignedAudioToken(signedToken);
      if (!verified || verified.callId !== callId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Invalid or expired audio token' });
        return;
      }
      orgId = verified.organizationId;
    } else {
      await new Promise<void>((resolve, reject) => {
        requireDeviceOrUserAuth(req, res, (err?: any) => (err ? reject(err) : resolve()));
      });
      if (res.headersSent) return;
      orgId = req.device?.organizationId || req.organizationId || null;
    }

    if (!orgId) {
      res.status(401).json({ error: 'Unauthorized', message: 'Authentication required' });
      return;
    }

    const db = getDatabase();
    const call = await db.getCallEventById(orgId, callId);
    if (!call) {
      res.status(404).json({ error: 'Not Found', message: 'Call not found in this organization' });
      return;
    }

    const matchedFile = findRecordingFile(callId);
    if (!matchedFile) {
      if (call.recordingStoragePath && isSupabaseStorageEnabled()) {
        const { recordingsBucket } = getSupabaseConfig();
        const supaSigned = await createSupabaseSignedUrl(recordingsBucket, call.recordingStoragePath, 300);
        if (supaSigned) {
          res.redirect(302, supaSigned);
          return;
        }
      }
      res.status(404).json({
        error: 'Not Found',
        message: 'No audio recording file has been uploaded for this call.'
      });
      return;
    }

    const stat = fs.statSync(matchedFile);
    const totalSize = stat.size;
    const ext = path.extname(matchedFile).toLowerCase();
    const contentType = MIME_BY_EXT[ext] || 'audio/wav';
    const range = req.headers.range;

    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!match) {
        res.status(416).set('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Number.parseInt(match[2], 10) : totalSize - 1;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || end >= totalSize) {
        res.status(416).set('Content-Range', `bytes */${totalSize}`).end();
        return;
      }

      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': contentType
      });
      fs.createReadStream(matchedFile, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Length': totalSize,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes'
    });
    fs.createReadStream(matchedFile).pipe(res);
  })
);

async function resolveAudioFileForAnalysis(call: CallEvent): Promise<{ filePath?: string; cleanup: () => void }> {
  const localFile = findRecordingFile(call.id);
  if (localFile) {
    return { filePath: localFile, cleanup: () => {} };
  }
  if (call.recordingStoragePath && isSupabaseStorageEnabled()) {
    const { recordingsBucket } = getSupabaseConfig();
    const buf = await downloadFromSupabaseStorage(recordingsBucket, call.recordingStoragePath);
    if (buf) {
      const ext = path.extname(call.recordingStoragePath).toLowerCase() || '.wav';
      const tmpPath = path.join(os.tmpdir(), `teletrack-rec-${call.id}-${Date.now()}${ext}`);
      fs.writeFileSync(tmpPath, buf);
      return { filePath: tmpPath, cleanup: () => safeCleanupFile(tmpPath) };
    }
  }
  return { filePath: undefined, cleanup: () => {} };
}

/**
 * GET /api/v1/call-recordings/:callId/analysis
 */
callRecordingRouter.get(
  '/:callId/analysis',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    const db = getDatabase();
    const call = await db.getCallEventById(req.organizationId!, callId);

    if (!call) {
      res.status(404).json({ error: 'Not Found', message: 'Call not found' });
      return;
    }

    if (call.aiAnalysis && call.aiAnalysis.speechDiagnostics && call.aiAnalysis.extractedLeadData) {
      res.json(call.aiAnalysis);
      return;
    }

    const resolved = await resolveAudioFileForAnalysis(call);
    try {
      const analysis = await aiAnalyzer.analyzeCall(call, resolved.filePath);
      await db.updateCallAiAnalysis(req.organizationId!, call.id, analysis);
      res.json(analysis);
    } finally {
      resolved.cleanup();
    }
  })
);

/**
 * POST /api/v1/call-recordings/:callId/reanalyze
 */
callRecordingRouter.post(
  '/:callId/reanalyze',
  requireUserAuth,
  requireOrgMember,
  asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { callId } = req.params;
    const db = getDatabase();
    const call = await db.getCallEventById(req.organizationId!, callId);

    if (!call) {
      res.status(404).json({ error: 'Not Found', message: 'Call not found' });
      return;
    }

    const resolved = await resolveAudioFileForAnalysis(call);
    try {
      const analysis = await aiAnalyzer.analyzeCall(call, resolved.filePath);
      await db.updateCallAiAnalysis(req.organizationId!, call.id, analysis);
      res.json({
        success: true,
        aiAnalysis: analysis
      });
    } finally {
      resolved.cleanup();
    }
  })
);
