import type { Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { mongodbAdapter } from '@better-auth/mongo-adapter';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { bearer, jwt } from 'better-auth/plugins';
import cors from 'cors';
import dotenv from 'dotenv';
import express, {
  type Application,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import createHttpError from 'http-errors';
import type { Db, MongoClient } from 'mongodb';
import mongoose, { model, Schema, type InferSchemaType } from 'mongoose';
import multer from 'multer';
import { z, ZodError, type ZodType } from 'zod';

dotenv.config();

function parsePort(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT value: "${value}"`);
  }

  return port;
}

function requireEnv(name: string, value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(`${name} is required`);
  }
  return trimmed;
}

const port = parsePort(process.env.PORT, 5000);
const betterAuthSecret = requireEnv(
  'BETTER_AUTH_SECRET',
  process.env.BETTER_AUTH_SECRET,
);

if (betterAuthSecret.length < 32) {
  throw new Error('BETTER_AUTH_SECRET must be at least 32 characters long');
}

const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || undefined;
const googleClientSecret =
  process.env.GOOGLE_CLIENT_SECRET?.trim() || undefined;

if (Boolean(googleClientId) !== Boolean(googleClientSecret)) {
  throw new Error(
    'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together',
  );
}

const env = Object.freeze({
  NODE_ENV: process.env.NODE_ENV ?? 'development',
  PORT: port,
  MONGODB_URI: process.env.MONGODB_URI?.trim() || undefined,
  CORS_ORIGIN: process.env.CORS_ORIGIN?.trim() || '*',
  BETTER_AUTH_SECRET: betterAuthSecret,
  BETTER_AUTH_URL:
    process.env.BETTER_AUTH_URL?.trim() || `http://localhost:${port}`,
  GOOGLE_CLIENT_ID: googleClientId,
  GOOGLE_CLIENT_SECRET: googleClientSecret,
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN?.trim() || '7d',
  IMGBB_API_KEY: process.env.IMGBB_API_KEY?.trim() || undefined,
});

const IMGBB_UPLOAD_URL =
  process.env.IMGBB_API_URL?.trim() || 'https://api.imgbb.com/1/upload';

type HttpError = createHttpError.HttpError;

function httpError(statusCode: number, message: string): HttpError {
  return createHttpError(statusCode, message);
}

function isHttpError(error: unknown): error is HttpError {
  return createHttpError.isHttpError(error);
}

const userSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Invalid email address'],
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    image: {
      type: String,
      trim: true,
    },
    phone: {
      type: String,
      trim: true,
      match: [/^\+?[0-9\s-]{7,20}$/, 'Invalid phone number'],
    },
    bio: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    role: {
      type: String,
      enum: ['patient', 'operator', 'admin'],
      default: 'patient',
    },
    dateOfBirth: {
      type: Date,
    },
    gender: {
      type: String,
      enum: ['male', 'female', 'other'],
    },
    address: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true, collection: 'users' },
);

userSchema.index({ role: 1, isActive: 1 });

type User = InferSchemaType<typeof userSchema>;
const UserModel = model<User>('User', userSchema);

const departmentSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true, collection: 'departments' },
);

departmentSchema.index({ isActive: 1 });

type Department = InferSchemaType<typeof departmentSchema>;
const DepartmentModel = model<Department>('Department', departmentSchema);

const doctorSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    department: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
    },
    specialization: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    qualification: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    experienceYears: {
      type: Number,
      required: true,
      min: 0,
      max: 80,
      default: 0,
    },
    consultationFee: {
      type: Number,
      required: true,
      min: 0,
    },
    bio: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    isAvailable: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true, collection: 'doctors' },
);

doctorSchema.index({ department: 1, isAvailable: 1 });
doctorSchema.index({ specialization: 1 });

type Doctor = InferSchemaType<typeof doctorSchema>;
const DoctorModel = model<Doctor>('Doctor', doctorSchema);

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const appointmentSlotSchema = new Schema(
  {
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    date: {
      type: Date,
      required: true,
    },
    startTime: {
      type: String,
      required: true,
      match: [TIME_PATTERN, 'startTime must use HH:mm format'],
    },
    endTime: {
      type: String,
      required: true,
      match: [TIME_PATTERN, 'endTime must use HH:mm format'],
      validate: {
        validator: function (
          this: { startTime?: string },
          value: string,
        ): boolean {
          return !this.startTime || value > this.startTime;
        },
        message: 'endTime must be later than startTime',
      },
    },
    status: {
      type: String,
      enum: ['available', 'booked', 'cancelled', 'blocked'],
      default: 'available',
    },
  },
  { timestamps: true, collection: 'appointment_slots' },
);

appointmentSlotSchema.index(
  { doctor: 1, date: 1, startTime: 1 },
  { unique: true, name: 'unique_doctor_slot' },
);
appointmentSlotSchema.index({ doctor: 1, date: 1, status: 1 });

type AppointmentSlot = InferSchemaType<typeof appointmentSlotSchema>;
const AppointmentSlotModel = model<AppointmentSlot>(
  'AppointmentSlot',
  appointmentSlotSchema,
);

const appointmentSchema = new Schema(
  {
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    department: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
    },
    slot: {
      type: Schema.Types.ObjectId,
      ref: 'AppointmentSlot',
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'completed', 'cancelled'],
      default: 'pending',
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    cancellationReason: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
  },
  { timestamps: true, collection: 'appointments' },
);

appointmentSchema.index(
  { slot: 1 },
  {
    unique: true,
    name: 'unique_active_appointment_per_slot',
    partialFilterExpression: {
      status: { $in: ['pending', 'confirmed', 'completed'] },
    },
  },
);
appointmentSchema.index({ patient: 1, status: 1, createdAt: -1 });
appointmentSchema.index({ doctor: 1, status: 1, createdAt: -1 });

type Appointment = InferSchemaType<typeof appointmentSchema>;
const AppointmentModel = model<Appointment>(
  'Appointment',
  appointmentSchema,
);

const paymentSchema = new Schema(
  {
    appointment: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
      unique: true,
    },
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      required: true,
      default: 'USD',
      uppercase: true,
      match: [/^[A-Z]{3}$/, 'currency must be a 3-letter ISO code'],
    },
    method: {
      type: String,
      required: true,
      enum: ['card', 'cash', 'bank_transfer', 'mobile_wallet', 'other'],
    },
    status: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'refunded', 'cancelled'],
      default: 'pending',
    },
    transactionId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    paidAt: {
      type: Date,
    },
  },
  { timestamps: true, collection: 'payments' },
);

paymentSchema.index({ patient: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });

type Payment = InferSchemaType<typeof paymentSchema>;
const PaymentModel = model<Payment>('Payment', paymentSchema);

const medicationSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },
    dosage: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    frequency: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    duration: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    instructions: {
      type: String,
      trim: true,
      maxlength: 300,
    },
  },
  { _id: false },
);

const prescriptionSchema = new Schema(
  {
    appointment: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
      unique: true,
    },
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    medications: {
      type: [medicationSchema],
      required: true,
      validate: {
        validator: (value: unknown[]) =>
          Array.isArray(value) && value.length > 0,
        message: 'At least one medication is required',
      },
    },
    notes: {
      type: String,
      trim: true,
      maxlength: 2000,
    },
  },
  { timestamps: true, collection: 'prescriptions' },
);

prescriptionSchema.index({ patient: 1, createdAt: -1 });
prescriptionSchema.index({ doctor: 1, createdAt: -1 });

type Prescription = InferSchemaType<typeof prescriptionSchema>;
const PrescriptionModel = model<Prescription>(
  'Prescription',
  prescriptionSchema,
);

const consultationNoteSchema = new Schema(
  {
    appointment: {
      type: Schema.Types.ObjectId,
      ref: 'Appointment',
      required: true,
      unique: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
    patient: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    chiefComplaint: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
    diagnosis: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    notes: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    followUpDate: {
      type: Date,
    },
  },
  { timestamps: true, collection: 'consultation_notes' },
);

consultationNoteSchema.index({ patient: 1, createdAt: -1 });
consultationNoteSchema.index({ doctor: 1, createdAt: -1 });

type ConsultationNote = InferSchemaType<typeof consultationNoteSchema>;
const ConsultationNoteModel = model<ConsultationNote>(
  'ConsultationNote',
  consultationNoteSchema,
);

const supportTicketSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Invalid email address'],
    },
    subject: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },
    status: {
      type: String,
      enum: ['open', 'in_progress', 'resolved', 'closed'],
      default: 'open',
    },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high'],
      default: 'medium',
    },
  },
  { timestamps: true, collection: 'support_tickets' },
);

supportTicketSchema.index({ status: 1, createdAt: -1 });
supportTicketSchema.index({ email: 1 });

type SupportTicket = InferSchemaType<typeof supportTicketSchema>;
const SupportTicketModel = model<SupportTicket>(
  'SupportTicket',
  supportTicketSchema,
);

const savedSpecialistSchema = new Schema(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    doctor: {
      type: Schema.Types.ObjectId,
      ref: 'Doctor',
      required: true,
    },
  },
  { timestamps: true, collection: 'saved_specialists' },
);

savedSpecialistSchema.index(
  { user: 1, doctor: 1 },
  { unique: true, name: 'unique_saved_specialist' },
);
savedSpecialistSchema.index({ doctor: 1 });

type SavedSpecialist = InferSchemaType<typeof savedSpecialistSchema>;
const SavedSpecialistModel = model<SavedSpecialist>(
  'SavedSpecialist',
  savedSpecialistSchema,
);

const READY_STATE: Record<number, string> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

async function connectDatabase(): Promise<void> {
  if (!env.MONGODB_URI) {
    return;
  }

  await mongoose.connect(env.MONGODB_URI);
  console.log('MongoDB connected');
}

async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

function getDatabaseStatus(): string {
  return READY_STATE[mongoose.connection.readyState] ?? 'unknown';
}

const PASSWORD_MIN_LENGTH = 6;
const PASSWORD_PATHS = new Set([
  '/sign-up/email',
  '/reset-password',
  '/change-password',
]);
const REGISTERABLE_ROLES = new Set(['patient', 'operator']);

interface AuthRequestBody {
  password?: unknown;
  newPassword?: unknown;
  role?: unknown;
}

function assertPasswordPolicy(password: unknown): void {
  if (typeof password !== 'string') {
    return;
  }

  if (
    password.length < PASSWORD_MIN_LENGTH ||
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password)
  ) {
    throw new APIError('BAD_REQUEST', {
      message:
        'Password must be at least 6 characters long and include at least one uppercase and one lowercase letter.',
    });
  }
}

function resolveTrustedOrigins(): string[] {
  const origins = new Set<string>();

  try {
    origins.add(new URL(env.BETTER_AUTH_URL).origin);
  } catch {
    origins.add(env.BETTER_AUTH_URL);
  }

  if (env.CORS_ORIGIN !== '*') {
    for (const origin of env.CORS_ORIGIN.split(',')) {
      const trimmed = origin.trim();
      if (!trimmed) {
        continue;
      }

      try {
        origins.add(new URL(trimmed).origin);
      } catch {
        origins.add(trimmed);
      }
    }
  }

  return [...origins];
}

function createAuth(db: Db, client?: MongoClient) {
  const googleEnabled = Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET,
  );

  if (!googleEnabled) {
    console.warn(
      'Google OAuth is disabled: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable it.',
    );
  }

  return betterAuth({
    database: mongodbAdapter(db, { client }),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: '/api/auth',
    trustedOrigins: resolveTrustedOrigins(),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: 128,
    },
    ...(googleEnabled
      ? {
          socialProviders: {
            google: {
              clientId: env.GOOGLE_CLIENT_ID!,
              clientSecret: env.GOOGLE_CLIENT_SECRET!,
            },
          },
        }
      : {}),
    user: {
      modelName: 'users',
      additionalFields: {
        role: {
          type: ['patient', 'operator', 'admin'],
          required: false,
          defaultValue: 'patient',
          input: true,
          returned: true,
        },
        phone: {
          type: 'string',
          required: false,
        },
        bio: {
          type: 'string',
          required: false,
        },
        dateOfBirth: {
          type: 'date',
          required: false,
        },
        gender: {
          type: ['male', 'female', 'other'],
          required: false,
        },
        address: {
          type: 'string',
          required: false,
        },
        isActive: {
          type: 'boolean',
          required: false,
          defaultValue: true,
          input: false,
          returned: true,
        },
      },
    },
    session: {
      modelName: 'sessions',
    },
    account: {
      modelName: 'accounts',
    },
    verification: {
      modelName: 'verifications',
    },
    plugins: [
      bearer(),
      jwt({
        jwt: {
          expirationTime: env.JWT_EXPIRES_IN,
          definePayload: ({ user }) => ({
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
          }),
        },
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = (ctx.body ?? {}) as AuthRequestBody;

        if (PASSWORD_PATHS.has(ctx.path)) {
          assertPasswordPolicy(
            ctx.path === '/sign-up/email' ? body.password : body.newPassword,
          );
        }

        if (ctx.path === '/sign-up/email' && body.role !== undefined) {
          if (
            typeof body.role !== 'string' ||
            !REGISTERABLE_ROLES.has(body.role)
          ) {
            throw new APIError('FORBIDDEN', {
              message: 'Only patient and operator accounts can be registered.',
            });
          }
        }

        if (ctx.path === '/update-user' && body.role !== undefined) {
          throw new APIError('FORBIDDEN', {
            message: 'User role cannot be changed.',
          });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const userRecord = user as unknown as Record<string, unknown>;
            const role =
              typeof userRecord.role === 'string' && userRecord.role
                ? userRecord.role
                : 'patient';

            if (role === 'admin') {
              throw new APIError('FORBIDDEN', {
                message: 'Admin accounts cannot be registered publicly.',
              });
            }

            if (!REGISTERABLE_ROLES.has(role)) {
              throw new APIError('BAD_REQUEST', {
                message: 'Role must be either patient or operator.',
              });
            }

            return { data: { ...user, role } };
          },
        },
        update: {
          before: async (data) => {
            if ('role' in data) {
              throw new APIError('FORBIDDEN', {
                message: 'User role cannot be changed.',
              });
            }

            return { data };
          },
        },
      },
    },
  });
}

type AuthInstance = ReturnType<typeof createAuth>;

let authInstance: AuthInstance | undefined;

function initAuth(db: Db, client?: MongoClient): AuthInstance {
  authInstance = createAuth(db, client);
  return authInstance;
}

function getAuth(): AuthInstance {
  if (!authInstance) {
    throw new Error('Authentication has not been initialized.');
  }
  return authInstance;
}

function isAuthInitialized(): boolean {
  return authInstance !== undefined;
}

let authRequestHandler: ReturnType<typeof toNodeHandler> | undefined;

function getAuthRequestHandler(): ReturnType<typeof toNodeHandler> {
  if (!authRequestHandler) {
    authRequestHandler = toNodeHandler(getAuth());
  }
  return authRequestHandler;
}

type UserRole = 'patient' | 'operator' | 'admin';

interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function toUserRole(value: unknown): UserRole | undefined {
  if (value === 'patient' || value === 'operator' || value === 'admin') {
    return value;
  }
  return undefined;
}

async function findActiveUserById(id: string): Promise<AuthUser | null> {
  if (!mongoose.isValidObjectId(id)) {
    return null;
  }

  const user = await UserModel.findById(id)
    .select('name email role isActive')
    .lean();

  if (!user || user.isActive === false) {
    return null;
  }

  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: toUserRole(user.role) ?? 'patient',
  };
}

async function getUserFromJwt(token: string): Promise<AuthUser | null> {
  const auth = getAuth();
  const result = await auth.api.verifyJWT({ body: { token } });
  const payload = (result as { payload?: Record<string, unknown> | null } | null)
    ?.payload;

  if (!payload) {
    return null;
  }

  const userId =
    typeof payload.sub === 'string'
      ? payload.sub
      : typeof payload.id === 'string'
        ? payload.id
        : undefined;

  if (!userId) {
    return null;
  }

  return findActiveUserById(userId);
}

async function getUserFromSession(req: Request): Promise<AuthUser | null> {
  const auth = getAuth();
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (!session || session.user.isActive === false) {
    return null;
  }

  const { user } = session;
  const role = toUserRole(user.role) ?? 'patient';

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role,
  };
}

async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  if (!isAuthInitialized()) {
    next(httpError(503, 'Authentication is not configured'));
    return;
  }

  try {
    let user: AuthUser | null = null;
    const authorization = req.headers.authorization;

    if (authorization?.toLowerCase().startsWith('bearer ')) {
      const token = authorization.slice(7).trim();
      if (token) {
        user = await getUserFromJwt(token);
      }
    }

    if (!user) {
      user = await getUserFromSession(req);
    }

    if (!user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    req.user = user;
    next();
  } catch (error) {
    if (error instanceof Error && error.name === 'APIError') {
      next(httpError(401, 'Invalid or expired authentication token'));
      return;
    }
    next(error);
  }
}

function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    if (!roles.includes(req.user.role)) {
      next(httpError(403, 'Insufficient permissions'));
      return;
    }

    next();
  };
}

interface ValidateSchemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

function validate(schemas: ValidateSchemas): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      if (schemas.query) {
        schemas.query.parse(req.query);
      }
      if (schemas.params) {
        schemas.params.parse(req.params);
      }
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const details = error.issues
          .map((issue) => `${issue.path.join('.') || 'value'}: ${issue.message}`)
          .join('; ');
        next(httpError(400, details));
        return;
      }
      next(error);
    }
  };
}

function notFound(req: Request, _res: Response, next: NextFunction): void {
  next(httpError(404, `Route ${req.method} ${req.originalUrl} not found`));
}

function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Image file is too large (max 5MB)'
        : err.message;
    res.status(400).json({ success: false, message });
    return;
  }

  const statusCode =
    isHttpError(err) && err.status >= 400 && err.status < 600 ? err.status : 500;

  const message =
    statusCode >= 500
      ? 'Internal server error'
      : err instanceof Error
        ? err.message
        : 'Request failed';

  if (statusCode >= 500) {
    console.error(err);
  }

  res.status(statusCode).json({
    success: false,
    message,
  });
}

function getHealthStatus() {
  return {
    success: true,
    status: 'ok',
    database: getDatabaseStatus(),
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  };
}

function getHealth(_req: Request, res: Response): void {
  res.status(200).json(getHealthStatus());
}

function getCurrentUser(req: Request, res: Response): void {
  res.status(200).json({
    success: true,
    user: req.user,
  });
}

async function loadAppointment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid appointment id'));
      return;
    }

    const appointment = await AppointmentModel.findById(id).lean();
    if (!appointment) {
      next(httpError(404, 'Appointment not found'));
      return;
    }

    res.locals.appointment = appointment;
    next();
  } catch (error) {
    next(error);
  }
}

function requireAppointmentAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    next(httpError(401, 'Authentication required'));
    return;
  }

  const appointment = res.locals.appointment as
    | { patient?: unknown }
    | undefined;

  if (!appointment) {
    next(httpError(404, 'Appointment not found'));
    return;
  }

  if (
    req.user.role === 'patient' &&
    String(appointment.patient) !== req.user.id
  ) {
    next(httpError(403, 'You do not have access to this appointment'));
    return;
  }

  next();
}

type SlotStatus = 'available' | 'booked' | 'cancelled' | 'blocked';
type AppointmentStatus = 'pending' | 'confirmed' | 'completed' | 'cancelled';

const SLOT_STATUSES: SlotStatus[] = [
  'available',
  'booked',
  'cancelled',
  'blocked',
];
const APPOINTMENT_STATUSES: AppointmentStatus[] = [
  'pending',
  'confirmed',
  'completed',
  'cancelled',
];

function isSlotStatus(value: unknown): value is SlotStatus {
  return (
    typeof value === 'string' &&
    (SLOT_STATUSES as string[]).includes(value)
  );
}

function isAppointmentStatus(value: unknown): value is AppointmentStatus {
  return (
    typeof value === 'string' &&
    (APPOINTMENT_STATUSES as string[]).includes(value)
  );
}

const appointmentsRouter = express.Router();

appointmentsRouter.use(requireAuth);

appointmentsRouter.get('/', async (req, res, next) => {
  try {
    const user = req.user!;
    const filter =
      user.role === 'patient'
        ? { patient: new mongoose.Types.ObjectId(user.id) }
        : {};

    const appointments = await AppointmentModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    res.status(200).json({ success: true, appointments });
  } catch (error) {
    next(error);
  }
});

appointmentsRouter.get(
  '/:id',
  loadAppointment,
  requireAppointmentAccess,
  (_req, res) => {
    res.status(200).json({
      success: true,
      appointment: res.locals.appointment,
    });
  },
);

appointmentsRouter.patch(
  '/:id',
  loadAppointment,
  requireAppointmentAccess,
  async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const updates: Record<string, unknown> = {};

      if (typeof body.reason === 'string') {
        updates.reason = body.reason;
      }
      if (typeof body.cancellationReason === 'string') {
        updates.cancellationReason = body.cancellationReason;
      }

      if (req.user!.role !== 'patient' && body.status !== undefined) {
        if (!isAppointmentStatus(body.status)) {
          next(httpError(400, 'Invalid appointment status'));
          return;
        }
        updates.status = body.status;
      }

      if (Object.keys(updates).length === 0) {
        next(httpError(400, 'No valid fields to update'));
        return;
      }

      const appointment = await AppointmentModel.findByIdAndUpdate(
        req.params.id,
        { $set: updates },
        { new: true, runValidators: true },
      ).lean();

      res.status(200).json({ success: true, appointment });
    } catch (error) {
      next(error);
    }
  },
);

appointmentsRouter.delete(
  '/:id',
  loadAppointment,
  requireAppointmentAccess,
  async (req, res, next) => {
    try {
      const appointment = await AppointmentModel.findByIdAndDelete(
        req.params.id,
      ).lean();

      res.status(200).json({ success: true, appointment });
    } catch (error) {
      next(error);
    }
  },
);

const slotsRouter = express.Router();

slotsRouter.use(requireAuth);

slotsRouter.get('/', async (req, res, next) => {
  try {
    const filter: Record<string, unknown> = {};
    const { doctor, date, status } = req.query;

    if (doctor !== undefined) {
      if (typeof doctor !== 'string' || !mongoose.isValidObjectId(doctor)) {
        next(httpError(400, 'Invalid doctor id'));
        return;
      }
      filter.doctor = new mongoose.Types.ObjectId(doctor);
    }

    if (date !== undefined) {
      if (typeof date !== 'string' || Number.isNaN(Date.parse(date))) {
        next(httpError(400, 'Invalid date'));
        return;
      }
      filter.date = new Date(date);
    }

    if (status !== undefined) {
      if (!isSlotStatus(status)) {
        next(httpError(400, 'Invalid slot status'));
        return;
      }
      filter.status = status;
    }

    const slots = await AppointmentSlotModel.find(filter)
      .sort({ date: 1, startTime: 1 })
      .limit(200)
      .lean();

    res.status(200).json({ success: true, slots });
  } catch (error) {
    next(error);
  }
});

slotsRouter.post(
  '/',
  requireRole('operator', 'admin'),
  async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { doctor, date, startTime, endTime, status } = body;

      if (
        typeof doctor !== 'string' ||
        !mongoose.isValidObjectId(doctor)
      ) {
        next(httpError(400, 'Invalid doctor id'));
        return;
      }

      if (typeof date !== 'string' || Number.isNaN(Date.parse(date))) {
        next(httpError(400, 'Invalid date'));
        return;
      }

      if (
        typeof startTime !== 'string' ||
        typeof endTime !== 'string' ||
        !TIME_PATTERN.test(startTime) ||
        !TIME_PATTERN.test(endTime) ||
        endTime <= startTime
      ) {
        next(
          httpError(400, 'startTime and endTime must be valid HH:mm times'),
        );
        return;
      }

      let slotStatus: SlotStatus | undefined;
      if (status !== undefined) {
        if (!isSlotStatus(status)) {
          next(httpError(400, 'Invalid slot status'));
          return;
        }
        slotStatus = status;
      }

      const slot = await AppointmentSlotModel.create({
        doctor: new mongoose.Types.ObjectId(doctor),
        date: new Date(date),
        startTime,
        endTime,
        ...(slotStatus ? { status: slotStatus } : {}),
      });

      res.status(201).json({ success: true, slot: slot.toObject() });
    } catch (error) {
      next(error);
    }
  },
);

slotsRouter.patch(
  '/:id',
  requireRole('operator', 'admin'),
  async (req, res, next) => {
    try {
      const id = req.params.id;
      if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
        next(httpError(400, 'Invalid slot id'));
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const updates: Record<string, unknown> = {};

      if (body.doctor !== undefined) {
        if (
          typeof body.doctor !== 'string' ||
          !mongoose.isValidObjectId(body.doctor)
        ) {
          next(httpError(400, 'Invalid doctor id'));
          return;
        }
        updates.doctor = new mongoose.Types.ObjectId(body.doctor);
      }

      if (body.date !== undefined) {
        if (
          typeof body.date !== 'string' ||
          Number.isNaN(Date.parse(body.date))
        ) {
          next(httpError(400, 'Invalid date'));
          return;
        }
        updates.date = new Date(body.date);
      }

      if (body.startTime !== undefined) {
        if (
          typeof body.startTime !== 'string' ||
          !TIME_PATTERN.test(body.startTime)
        ) {
          next(httpError(400, 'startTime must use HH:mm format'));
          return;
        }
        updates.startTime = body.startTime;
      }

      if (body.endTime !== undefined) {
        if (
          typeof body.endTime !== 'string' ||
          !TIME_PATTERN.test(body.endTime)
        ) {
          next(httpError(400, 'endTime must use HH:mm format'));
          return;
        }
        updates.endTime = body.endTime;
      }

      if (body.status !== undefined) {
        if (!isSlotStatus(body.status)) {
          next(httpError(400, 'Invalid slot status'));
          return;
        }
        updates.status = body.status;
      }

      if (Object.keys(updates).length === 0) {
        next(httpError(400, 'No valid fields to update'));
        return;
      }

      const slot = await AppointmentSlotModel.findByIdAndUpdate(
        id,
        { $set: updates },
        { new: true, runValidators: true },
      ).lean();

      if (!slot) {
        next(httpError(404, 'Slot not found'));
        return;
      }

      res.status(200).json({ success: true, slot });
    } catch (error) {
      next(error);
    }
  },
);

slotsRouter.delete(
  '/:id',
  requireRole('operator', 'admin'),
  async (req, res, next) => {
    try {
      const id = req.params.id;
      if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
        next(httpError(400, 'Invalid slot id'));
        return;
      }

      const slot = await AppointmentSlotModel.findByIdAndDelete(id).lean();
      if (!slot) {
        next(httpError(404, 'Slot not found'));
        return;
      }

      res.status(200).json({ success: true, slot });
    } catch (error) {
      next(error);
    }
  },
);

const profileImageUrlSchema = z
  .string()
  .trim()
  .url('Invalid profile image URL')
  .max(2048);

const profileUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[0-9\s-]{7,20}$/, 'Invalid phone number')
      .nullable()
      .optional(),
    bio: z.string().trim().max(1000).nullable().optional(),
    dateOfBirth: z
      .string()
      .refine(
        (value) => !Number.isNaN(Date.parse(value)),
        'Invalid date of birth',
      )
      .transform((value) => new Date(value))
      .nullable()
      .optional(),
    gender: z.enum(['male', 'female', 'other']).nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(),
    profileImageUrl: profileImageUrlSchema.nullable().optional(),
    image: profileImageUrlSchema.nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one profile field is required',
  });

const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const profileImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!ALLOWED_IMAGE_TYPES.has(file.mimetype)) {
      callback(
        httpError(400, 'Only JPEG, PNG, WEBP, or GIF images are allowed'),
      );
      return;
    }
    callback(null, true);
  },
});

function serializeProfile(user: Record<string, unknown>) {
  return {
    id: String(user._id),
    name: user.name ?? null,
    email: user.email ?? null,
    emailVerified: user.emailVerified ?? false,
    role: user.role ?? 'patient',
    phone: user.phone ?? null,
    bio: user.bio ?? null,
    dateOfBirth: user.dateOfBirth ?? null,
    gender: user.gender ?? null,
    address: user.address ?? null,
    profileImageUrl: user.image ?? null,
    isActive: user.isActive ?? true,
    createdAt: user.createdAt ?? null,
    updatedAt: user.updatedAt ?? null,
  };
}

function resolveProfileUserId(req: Request): string | null {
  const param = req.params.userId;
  const userId = typeof param === 'string' ? param : req.user?.id;

  if (!userId || !mongoose.isValidObjectId(userId)) {
    return null;
  }

  return userId;
}

function requireSelfOrAdmin() {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    const targetId = req.params.userId;

    if (
      req.user.role === 'admin' ||
      (typeof targetId === 'string' && targetId === req.user.id)
    ) {
      next();
      return;
    }

    next(httpError(403, 'You do not have permission to access this profile'));
  };
}

async function getProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveProfileUserId(req);
    if (!userId) {
      next(httpError(400, 'Invalid user id'));
      return;
    }

    const user = await UserModel.findById(userId).select('-__v').lean();
    if (!user) {
      next(httpError(404, 'User profile not found'));
      return;
    }

    res.status(200).json({
      success: true,
      profile: serializeProfile(user as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function updateProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveProfileUserId(req);
    if (!userId) {
      next(httpError(400, 'Invalid user id'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};

    if (body.name !== undefined) {
      updates.name = body.name;
    }
    if (body.phone !== undefined) {
      updates.phone = body.phone;
    }
    if (body.bio !== undefined) {
      updates.bio = body.bio;
    }
    if (body.dateOfBirth !== undefined) {
      updates.dateOfBirth = body.dateOfBirth;
    }
    if (body.gender !== undefined) {
      updates.gender = body.gender;
    }
    if (body.address !== undefined) {
      updates.address = body.address;
    }

    const imageUrl =
      body.profileImageUrl !== undefined ? body.profileImageUrl : body.image;
    if (imageUrl !== undefined) {
      updates.image = imageUrl;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid profile fields to update'));
      return;
    }

    const user = await UserModel.findByIdAndUpdate(
      userId,
      { $set: updates },
      { new: true, runValidators: true },
    )
      .select('-__v')
      .lean();

    if (!user) {
      next(httpError(404, 'User profile not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      profile: serializeProfile(user as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function uploadImageToImgBB(file: Express.Multer.File): Promise<string> {
  if (!env.IMGBB_API_KEY) {
    throw httpError(503, 'Profile image upload is not configured');
  }

  const formData = new FormData();
  formData.append('image', file.buffer.toString('base64'));
  if (file.originalname) {
    formData.append('name', file.originalname);
  }

  let upstream: Awaited<ReturnType<typeof fetch>>;
  try {
    upstream = await fetch(
      `${IMGBB_UPLOAD_URL}?key=${encodeURIComponent(env.IMGBB_API_KEY)}`,
      {
        method: 'POST',
        body: formData,
        signal: AbortSignal.timeout(15000),
      },
    );
  } catch {
    throw httpError(502, 'Unable to reach the image upload service');
  }

  const payload = (await upstream.json().catch(() => null)) as {
    success?: boolean;
    data?: { url?: string; display_url?: string };
  } | null;

  const imageUrl = payload?.data?.url ?? payload?.data?.display_url;
  if (!upstream.ok || !payload?.success || !imageUrl) {
    throw httpError(502, 'Failed to upload profile image');
  }

  return imageUrl;
}

async function uploadProfileImage(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = resolveProfileUserId(req);
    if (!userId) {
      next(httpError(400, 'Invalid user id'));
      return;
    }

    if (!req.file) {
      next(httpError(400, 'Profile image file is required'));
      return;
    }

    const existingUser = await UserModel.findById(userId)
      .select('_id')
      .lean();
    if (!existingUser) {
      next(httpError(404, 'User profile not found'));
      return;
    }

    const profileImageUrl = await uploadImageToImgBB(req.file);

    const user = await UserModel.findByIdAndUpdate(
      userId,
      { $set: { image: profileImageUrl } },
      { new: true, runValidators: true },
    )
      .select('-__v')
      .lean();

    res.status(200).json({
      success: true,
      message: 'Profile image uploaded successfully',
      profileImageUrl,
      profile: serializeProfile(user as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

const profileRouter = express.Router();

profileRouter.use(requireAuth);
profileRouter.get('/', getProfile);
profileRouter.patch(
  '/',
  validate({ body: profileUpdateSchema }),
  updateProfile,
);
profileRouter.post(
  '/image',
  profileImageUpload.single('image'),
  uploadProfileImage,
);
profileRouter.get('/:userId', requireSelfOrAdmin(), getProfile);
profileRouter.patch(
  '/:userId',
  requireSelfOrAdmin(),
  validate({ body: profileUpdateSchema }),
  updateProfile,
);
profileRouter.post(
  '/:userId/image',
  requireSelfOrAdmin(),
  profileImageUpload.single('image'),
  uploadProfileImage,
);

const adminRouter = express.Router();

adminRouter.use(requireAuth, requireRole('admin'));
adminRouter.get('/users/:userId/profile', getProfile);
adminRouter.patch(
  '/users/:userId/profile',
  validate({ body: profileUpdateSchema }),
  updateProfile,
);
adminRouter.post(
  '/users/:userId/image',
  profileImageUpload.single('image'),
  uploadProfileImage,
);
adminRouter.use((req, res) => {
  res.status(200).json({
    success: true,
    area: 'admin',
    path: req.originalUrl,
    user: req.user,
  });
});

const healthRouter = express.Router();

healthRouter.get('/', getHealth);

const authRouter = express.Router();

authRouter.get('/me', requireAuth, getCurrentUser);

const apiRouter = express.Router();

apiRouter.use('/health', healthRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/profile', profileRouter);

function createApp(): Application {
  const app = express();

  app.disable('x-powered-by');

  const allowedOrigins =
    env.CORS_ORIGIN === '*'
      ? true
      : env.CORS_ORIGIN.split(',')
          .map((origin) => origin.trim())
          .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      exposedHeaders: ['set-auth-token', 'set-auth-jwt'],
    }),
  );

  app.all('/api/auth/*splat', (req, res, next) => {
    if (!isAuthInitialized()) {
      next(httpError(503, 'Authentication is not configured'));
      return;
    }

    Promise.resolve(getAuthRequestHandler()(req, res)).catch(next);
  });

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.use('/api/appointments', appointmentsRouter);
  app.use('/api/slots', slotsRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/v1', apiRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

async function initialize(): Promise<void> {
  if (env.MONGODB_URI) {
    await connectDatabase();
  } else if (env.NODE_ENV === 'production') {
    throw new Error('MONGODB_URI is required in production');
  } else {
    console.warn(
      'MONGODB_URI is not set; starting without a database connection.',
    );
  }

  if (mongoose.connection.db) {
    initAuth(mongoose.connection.db, mongoose.connection.getClient());
  } else {
    console.warn(
      'MONGODB_URI is not set; authentication routes are disabled.',
    );
  }
}

await initialize().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});

const app = createApp();

let server: Server | undefined;
let isShuttingDown = false;

function startServer(): void {
  server = app.listen(env.PORT, () => {
    console.log(
      `Server listening on http://localhost:${env.PORT} (${env.NODE_ENV})`,
    );
  });
}

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.log(`${signal} received; shutting down...`);

  if (server) {
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => (error ? reject(error) : resolve()));
    });
  }

  await disconnectDatabase();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

const isMainModule =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  startServer();
}

export default app;