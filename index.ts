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
import OpenAI from 'openai';
import Stripe from 'stripe';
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

const stripeCurrency =
  process.env.STRIPE_CURRENCY?.trim().toLowerCase() || 'usd';
if (!/^[a-z]{3}$/.test(stripeCurrency)) {
  throw new Error('STRIPE_CURRENCY must be a 3-letter ISO currency code');
}

const stripeApiPortRaw = process.env.STRIPE_API_PORT?.trim();
let stripeApiPort: number | undefined;
if (stripeApiPortRaw) {
  const parsedPort = Number(stripeApiPortRaw);
  if (
    !Number.isInteger(parsedPort) ||
    parsedPort <= 0 ||
    parsedPort > 65535
  ) {
    throw new Error(`Invalid STRIPE_API_PORT value: "${stripeApiPortRaw}"`);
  }
  stripeApiPort = parsedPort;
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
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY?.trim() || undefined,
  STRIPE_WEBHOOK_SECRET:
    process.env.STRIPE_WEBHOOK_SECRET?.trim() || undefined,
  STRIPE_CURRENCY: stripeCurrency,
  STRIPE_SUCCESS_URL: process.env.STRIPE_SUCCESS_URL?.trim() || undefined,
  STRIPE_CANCEL_URL: process.env.STRIPE_CANCEL_URL?.trim() || undefined,
  STRIPE_API_HOST: process.env.STRIPE_API_HOST?.trim() || undefined,
  STRIPE_API_PORT: stripeApiPort,
  STRIPE_API_PROTOCOL: process.env.STRIPE_API_PROTOCOL?.trim() || undefined,
  OPENAI_API_KEY:
    process.env.OPENAI_API_KEY?.trim() ||
    process.env.AI_API_KEY?.trim() ||
    undefined,
  OPENAI_MODEL:
    process.env.OPENAI_MODEL?.trim() ||
    process.env.AI_MODEL?.trim() ||
    'gpt-4o-mini',
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL?.trim() || undefined,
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

const specialtySchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    department: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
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
  { timestamps: true, collection: 'specialties' },
);

specialtySchema.index({ department: 1, isActive: 1 });

type Specialty = InferSchemaType<typeof specialtySchema>;
const SpecialtyModel = model<Specialty>('Specialty', specialtySchema);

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
      trim: true,
      maxlength: 200,
    },
    location: {
      type: String,
      trim: true,
      maxlength: 200,
    },
    licenseNumber: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    licenseDocumentUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
    },
    certificateUrl: {
      type: String,
      trim: true,
      maxlength: 2048,
    },
    verificationNote: {
      type: String,
      trim: true,
      maxlength: 1000,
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
    medicalConditions: {
      type: [String],
      default: [],
    },
    isAvailable: {
      type: Boolean,
      default: true,
    },
    verificationStatus: {
      type: String,
      enum: ['pending', 'verified', 'rejected'],
      default: 'pending',
    },
    isFeatured: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true, collection: 'doctors' },
);

doctorSchema.index({ department: 1, isAvailable: 1 });
doctorSchema.index({ specialization: 1 });
doctorSchema.index({ location: 1 });
doctorSchema.index({ verificationStatus: 1, isFeatured: 1 });
doctorSchema.index({ department: 1, specialization: 1, consultationFee: 1 });
doctorSchema.index({ specialization: 1, location: 1, consultationFee: 1 });
doctorSchema.index({ medicalConditions: 1 });
doctorSchema.index({ consultationFee: 1 });
doctorSchema.index({ verificationStatus: 1, createdAt: -1 });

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
    consultationFee: {
      type: Number,
      required: true,
      min: 0,
    },
    consultationMode: {
      type: String,
      enum: ['in_person', 'online'],
      default: 'in_person',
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
appointmentSlotSchema.index({
  doctor: 1,
  date: 1,
  status: 1,
  startTime: 1,
  endTime: 1,
});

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
    consultationMode: {
      type: String,
      enum: ['in_person', 'online'],
      default: 'in_person',
    },
    consultationFee: {
      type: Number,
      min: 0,
      default: 0,
    },
    rating: {
      type: Number,
      min: 1,
      max: 5,
    },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'in_progress', 'completed', 'cancelled'],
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
    bookingReference: {
      type: String,
      trim: true,
    },
    stripeSessionId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    stripePaymentIntentId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    stripeCheckoutUrl: {
      type: String,
      trim: true,
    },
    lastStripeEventId: {
      type: String,
      trim: true,
    },
    paidAt: {
      type: Date,
    },
    failedAt: {
      type: Date,
    },
    cancelledAt: {
      type: Date,
    },
  },
  { timestamps: true, collection: 'payments' },
);

paymentSchema.index({ patient: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });
paymentSchema.index({ bookingReference: 1 });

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
    adminResponse: {
      type: String,
      trim: true,
      maxlength: 5000,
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

  await mongoose.connect(env.MONGODB_URI, {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    maxPoolSize: env.NODE_ENV === 'production' ? 10 : 20,
    minPoolSize: 0,
    maxIdleTimeMS: 30000,
  });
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

function formatZodError(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || 'value'}: ${issue.message}`)
    .join('; ');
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
        next(httpError(400, formatZodError(error)));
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

  const httpErr = isHttpError(err);
  const statusCode =
    httpErr && err.status >= 400 && err.status < 600 ? err.status : 500;

  const message =
    httpErr && err.message
      ? err.message
      : statusCode >= 500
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

async function requireAppointmentAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    const appointment = res.locals.appointment as
      | { patient?: unknown; doctor?: unknown }
      | undefined;

    if (!appointment) {
      next(httpError(404, 'Appointment not found'));
      return;
    }

    if (req.user.role === 'admin') {
      next();
      return;
    }

    if (req.user.role === 'patient') {
      if (String(appointment.patient) !== req.user.id) {
        next(httpError(403, 'You do not have access to this appointment'));
        return;
      }
      next();
      return;
    }

    if (req.user.role === 'operator') {
      const doctor = await DoctorModel.findOne({
        user: new mongoose.Types.ObjectId(req.user.id),
      })
        .select('_id')
        .lean();

      if (!doctor) {
        next(httpError(403, 'Doctor profile not found'));
        return;
      }

      if (String(appointment.doctor) !== String(doctor._id)) {
        next(
          httpError(
            403,
            'You do not have permission to access this appointment',
          ),
        );
        return;
      }

      res.locals.sessionDoctor = doctor;
      next();
      return;
    }

    next(httpError(403, 'Insufficient permissions'));
  } catch (error) {
    next(error);
  }
}

type SlotStatus = 'available' | 'booked' | 'cancelled' | 'blocked';
type AppointmentStatus =
  | 'pending'
  | 'confirmed'
  | 'in_progress'
  | 'completed'
  | 'cancelled';

const SLOT_STATUSES: SlotStatus[] = [
  'available',
  'booked',
  'cancelled',
  'blocked',
];
const APPOINTMENT_STATUSES: AppointmentStatus[] = [
  'pending',
  'confirmed',
  'in_progress',
  'completed',
  'cancelled',
];
const UPCOMING_APPOINTMENT_STATUSES: AppointmentStatus[] = [
  'pending',
  'confirmed',
  'in_progress',
];
const CANCELLABLE_APPOINTMENT_STATUSES: AppointmentStatus[] = [
  'pending',
  'confirmed',
];
const APPOINTMENT_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> =
  {
    pending: ['confirmed', 'in_progress'],
    confirmed: ['in_progress'],
    in_progress: ['completed'],
    completed: [],
    cancelled: [],
  };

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

function isCancellableAppointmentStatus(status: AppointmentStatus): boolean {
  return CANCELLABLE_APPOINTMENT_STATUSES.includes(status);
}

const appointmentBookingSchema = z
  .object({
    slotId: z.string().trim().optional(),
    slot: z.string().trim().optional(),
    doctorId: z.string().trim().optional(),
    doctor: z.string().trim().optional(),
    date: z.string().trim().optional(),
    appointmentDate: z.string().trim().optional(),
    startTime: z.string().trim().optional(),
    time: z.string().trim().optional(),
    endTime: z.string().trim().optional(),
    consultationMode: z.string().trim().optional(),
    mode: z.string().trim().optional(),
    reason: z.string().trim().max(1000).optional(),
  })
  .refine(
    (data) => {
      const hasSlot = Boolean(data.slotId ?? data.slot);
      const hasSelection = Boolean(
        (data.doctorId ?? data.doctor) &&
          (data.date ?? data.appointmentDate) &&
          (data.startTime ?? data.time),
      );
      return hasSlot || hasSelection;
    },
    {
      message:
        'slotId or doctor, date, and startTime are required to book an appointment',
    },
  );

async function bookAppointment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawSlotId = (body.slotId ?? body.slot) as string | undefined;
    const rawDoctorId = (body.doctorId ?? body.doctor) as string | undefined;
    const rawDate = (body.date ?? body.appointmentDate) as
      | string
      | undefined;
    const rawStartTime = (body.startTime ?? body.time) as
      | string
      | undefined;
    const rawEndTime = body.endTime as string | undefined;
    const rawMode = (body.consultationMode ?? body.mode) as
      | string
      | undefined;
    const reason = body.reason as string | undefined;

    if (rawSlotId !== undefined && !mongoose.isValidObjectId(rawSlotId)) {
      next(httpError(400, 'Invalid slot id'));
      return;
    }
    if (rawDoctorId !== undefined && !mongoose.isValidObjectId(rawDoctorId)) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }
    if (rawStartTime !== undefined && !TIME_PATTERN.test(rawStartTime)) {
      next(httpError(400, 'startTime must use HH:mm format'));
      return;
    }
    if (rawEndTime !== undefined && !TIME_PATTERN.test(rawEndTime)) {
      next(httpError(400, 'endTime must use HH:mm format'));
      return;
    }

    const parsedDate =
      rawDate !== undefined ? normalizeSlotDate(rawDate) : undefined;
    let requestedMode: 'in_person' | 'online' | undefined;
    if (rawMode !== undefined) {
      requestedMode = normalizeConsultationMode(rawMode);
      if (!requestedMode) {
        next(httpError(400, 'Invalid consultation mode'));
        return;
      }
    }

    let slot;
    if (rawSlotId) {
      slot = await AppointmentSlotModel.findById(rawSlotId).lean();
    } else {
      if (!rawDoctorId || !parsedDate || !rawStartTime) {
        next(
          httpError(
            400,
            'doctor, date, and startTime are required when slotId is omitted',
          ),
        );
        return;
      }

      let doctorLookupId = new mongoose.Types.ObjectId(rawDoctorId);
      const doctorByUser = await DoctorModel.findOne({
        user: doctorLookupId,
      })
        .select('_id')
        .lean();
      if (doctorByUser) {
        doctorLookupId = doctorByUser._id;
      }

      slot = await AppointmentSlotModel.findOne({
        doctor: doctorLookupId,
        date: parsedDate,
        startTime: rawStartTime,
      }).lean();
    }

    if (!slot) {
      next(httpError(404, 'Slot not found'));
      return;
    }

    const doctor = await DoctorModel.findById(slot.doctor).lean();
    if (!doctor) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    if (
      rawDoctorId !== undefined &&
      String(doctor._id) !== rawDoctorId &&
      String(doctor.user) !== rawDoctorId
    ) {
      next(httpError(400, 'Doctor does not match the selected slot'));
      return;
    }

    if (parsedDate !== undefined) {
      const slotDate = normalizeSlotDate(slot.date);
      if (slotDate.getTime() !== parsedDate.getTime()) {
        next(
          httpError(400, 'Appointment date does not match the selected slot'),
        );
        return;
      }
    }

    if (rawStartTime !== undefined && rawStartTime !== slot.startTime) {
      next(httpError(400, 'Selected time does not match the slot'));
      return;
    }
    if (rawEndTime !== undefined && rawEndTime !== slot.endTime) {
      next(httpError(400, 'Selected time does not match the slot'));
      return;
    }

    const slotMode = (slot.consultationMode ?? 'in_person') as
      | 'in_person'
      | 'online';
    if (requestedMode !== undefined && requestedMode !== slotMode) {
      next(
        httpError(400, 'Consultation mode does not match the selected slot'),
      );
      return;
    }

    const activeAppointment = await AppointmentModel.exists({
      slot: slot._id,
      status: { $in: ['pending', 'confirmed'] },
    });

    if (activeAppointment || slot.status === 'booked') {
      next(httpError(409, 'Slot is already booked'));
      return;
    }

    if (slot.status !== 'available') {
      next(httpError(409, `Slot is ${slot.status} and unavailable`));
      return;
    }

    const claimedSlot = await AppointmentSlotModel.findOneAndUpdate(
      { _id: slot._id, status: 'available' },
      { $set: { status: 'booked' } },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!claimedSlot) {
      next(httpError(409, 'Slot is no longer available'));
      return;
    }

    const consultationFee =
      typeof slot.consultationFee === 'number'
        ? slot.consultationFee
        : Number(doctor.consultationFee ?? 0);

    const payload: Record<string, unknown> = {
      patient: new mongoose.Types.ObjectId(req.user!.id),
      doctor: new mongoose.Types.ObjectId(String(doctor._id)),
      department: new mongoose.Types.ObjectId(String(doctor.department)),
      slot: new mongoose.Types.ObjectId(String(slot._id)),
      consultationMode: slotMode,
      consultationFee,
      status: 'confirmed',
    };

    if (typeof reason === 'string' && reason.length > 0) {
      payload.reason = reason;
    }

    try {
      const appointment = await AppointmentModel.create(
        payload as unknown as Partial<Appointment>,
      );

      res.status(201).json({
        success: true,
        message: 'Appointment booked successfully',
        appointment: appointment.toObject(),
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        next(httpError(409, 'Slot is already booked'));
        return;
      }

      await AppointmentSlotModel.updateOne(
        { _id: slot._id, status: 'booked' },
        { $set: { status: 'available' } },
      );
      next(error);
    }
  } catch (error) {
    next(error);
  }
}

const appointmentUpdateSchema = z
  .object({
    status: z
      .enum(['pending', 'confirmed', 'in_progress', 'completed', 'cancelled'])
      .optional(),
    reason: z.string().trim().max(1000).optional(),
    cancellationReason: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one appointment field is required',
  });

const appointmentStatusUpdateSchema = z
  .object({
    status: z.enum([
      'pending',
      'confirmed',
      'in_progress',
      'completed',
      'cancelled',
    ]),
  })
  .strict();

const appointmentCancelSchema = z
  .object({
    cancellationReason: z.string().trim().max(1000).optional(),
  })
  .strict();

function applyAppointmentStatusFilter(
  filter: mongoose.QueryFilter<Appointment>,
  raw: unknown,
): void {
  if (raw === undefined) {
    return;
  }

  if (typeof raw !== 'string' || raw.trim() === '') {
    throw httpError(400, 'Invalid appointment status filter');
  }

  const value = raw.trim().toLowerCase();
  if (value === 'all') {
    return;
  }

  if (value === 'upcoming' || value === 'active') {
    filter.status = {
      $in: [...UPCOMING_APPOINTMENT_STATUSES],
    };
    return;
  }

  if (isAppointmentStatus(value)) {
    filter.status = value;
    return;
  }

  throw httpError(400, 'Invalid appointment status filter');
}

function applyRequestedStatusFilter(
  req: Request,
  filter: mongoose.QueryFilter<Appointment>,
  forcedScope?: 'upcoming' | 'completed',
): void {
  if (forcedScope) {
    applyAppointmentStatusFilter(filter, forcedScope);
    return;
  }

  const scope = getQueryString(
    req.query.status ?? req.query.scope ?? req.query.type ?? req.query.view,
  );
  if (scope !== undefined) {
    applyAppointmentStatusFilter(filter, scope);
  }

  if (req.query.upcoming !== undefined) {
    const upcoming = parseBooleanQuery(req.query.upcoming, 'upcoming');
    if (upcoming === true) {
      applyAppointmentStatusFilter(filter, 'upcoming');
    }
  }
}

async function listAppointments(
  req: Request,
  res: Response,
  next: NextFunction,
  forcedScope?: 'upcoming' | 'completed',
): Promise<void> {
  try {
    const user = req.user!;
    const filter: mongoose.QueryFilter<Appointment> = {};

    if (user.role === 'patient') {
      filter.patient = new mongoose.Types.ObjectId(user.id);
    } else if (user.role === 'operator') {
      const doctor = await DoctorModel.findOne({
        user: new mongoose.Types.ObjectId(user.id),
      })
        .select('_id')
        .lean();

      if (!doctor) {
        next(httpError(403, 'Doctor profile not found'));
        return;
      }
      filter.doctor = doctor._id;
    }

    applyRequestedStatusFilter(req, filter, forcedScope);

    const appointments = await AppointmentModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    res.status(200).json({
      success: true,
      count: appointments.length,
      appointments,
    });
  } catch (error) {
    next(error);
  }
}

async function listOperatorQueue(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctor = await DoctorModel.findOne({
      user: new mongoose.Types.ObjectId(req.user!.id),
    })
      .select('_id')
      .lean();

    if (!doctor) {
      next(httpError(403, 'Doctor profile not found'));
      return;
    }

    const filter: mongoose.QueryFilter<Appointment> = {
      doctor: doctor._id,
    };
    applyRequestedStatusFilter(req, filter);

    const appointments = await AppointmentModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    res.status(200).json({
      success: true,
      count: appointments.length,
      appointments,
    });
  } catch (error) {
    next(error);
  }
}

async function cancelAppointment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const parsed = appointmentCancelSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      next(httpError(400, formatZodError(parsed.error)));
      return;
    }

    const appointment = res.locals.appointment as Record<string, unknown>;
    const currentStatus = isAppointmentStatus(appointment.status)
      ? appointment.status
      : 'pending';

    if (!isCancellableAppointmentStatus(currentStatus)) {
      next(
        httpError(
          400,
          `Appointments with '${currentStatus}' status cannot be cancelled`,
        ),
      );
      return;
    }

    const updates: Record<string, unknown> = { status: 'cancelled' };
    if (parsed.data.cancellationReason !== undefined) {
      updates.cancellationReason = parsed.data.cancellationReason;
    }

    const updated = await AppointmentModel.findOneAndUpdate(
      {
        _id: appointment._id,
        status: { $in: [...CANCELLABLE_APPOINTMENT_STATUSES] },
      },
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!updated) {
      next(
        httpError(400, 'Appointment is no longer eligible for cancellation'),
      );
      return;
    }

    await AppointmentSlotModel.updateOne(
      { _id: appointment.slot, status: 'booked' },
      { $set: { status: 'available' } },
    );

    res.status(200).json({
      success: true,
      message: 'Appointment cancelled successfully',
      appointment: updated,
    });
  } catch (error) {
    next(error);
  }
}

async function updateAppointment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawId = req.params.id;
    if (typeof rawId !== 'string' || !mongoose.isValidObjectId(rawId)) {
      next(httpError(400, 'Invalid appointment id'));
      return;
    }
    const id = rawId;

    const appointment = res.locals.appointment as Record<string, unknown>;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const user = req.user!;
    const currentStatus = isAppointmentStatus(appointment.status)
      ? appointment.status
      : 'pending';
    const requestedStatus = body.status;
    const updates: Record<string, unknown> = {};

    if (requestedStatus !== undefined) {
      if (!isAppointmentStatus(requestedStatus)) {
        next(httpError(400, 'Invalid appointment status'));
        return;
      }

      if (user.role === 'patient') {
        if (requestedStatus !== 'cancelled') {
          next(
            httpError(
              403,
              'Patients can only cancel their own appointments',
            ),
          );
          return;
        }

        if (!isCancellableAppointmentStatus(currentStatus)) {
          next(
            httpError(
              400,
              `Appointments with '${currentStatus}' status cannot be cancelled`,
            ),
          );
          return;
        }

        updates.status = 'cancelled';
      } else {
        if (currentStatus === requestedStatus) {
          next(
            httpError(400, `Appointment is already ${currentStatus}`),
          );
          return;
        }

        if (
          !APPOINTMENT_TRANSITIONS[currentStatus].includes(requestedStatus)
        ) {
          next(
            httpError(
              400,
              `Invalid appointment status transition from ${currentStatus} to ${requestedStatus}`,
            ),
          );
          return;
        }

        updates.status = requestedStatus;
      }
    }

    if (user.role !== 'patient' || requestedStatus === undefined) {
      if (typeof body.reason === 'string') {
        updates.reason = body.reason;
      }
      if (typeof body.cancellationReason === 'string') {
        updates.cancellationReason = body.cancellationReason;
      }
    } else if (typeof body.cancellationReason === 'string') {
      updates.cancellationReason = body.cancellationReason;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid fields to update'));
      return;
    }

    if (updates.status === 'cancelled' && user.role === 'patient') {
      const updated = await AppointmentModel.findOneAndUpdate(
        {
          _id: id,
          status: { $in: [...CANCELLABLE_APPOINTMENT_STATUSES] },
        },
        { $set: updates },
        { returnDocument: 'after', runValidators: true },
      ).lean();

      if (!updated) {
        next(
          httpError(
            400,
            'Appointment is no longer eligible for cancellation',
          ),
        );
        return;
      }

      await AppointmentSlotModel.updateOne(
        { _id: appointment.slot, status: 'booked' },
        { $set: { status: 'available' } },
      );

      res.status(200).json({
        success: true,
        message: 'Appointment cancelled successfully',
        appointment: updated,
      });
      return;
    }

    const updated = await AppointmentModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!updated) {
      next(httpError(404, 'Appointment not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Appointment updated successfully',
      appointment: updated,
    });
  } catch (error) {
    next(error);
  }
}

const appointmentsRouter = express.Router();

appointmentsRouter.use(requireAuth);

appointmentsRouter.post(
  '/',
  requireRole('patient'),
  validate({ body: appointmentBookingSchema }),
  bookAppointment,
);

appointmentsRouter.get('/queue', requireRole('operator'), listOperatorQueue);
appointmentsRouter.get('/upcoming', (req, res, next) =>
  listAppointments(req, res, next, 'upcoming'),
);
appointmentsRouter.get('/completed', (req, res, next) =>
  listAppointments(req, res, next, 'completed'),
);
appointmentsRouter.get('/', (req, res, next) =>
  listAppointments(req, res, next),
);

appointmentsRouter.patch(
  '/:id/cancel',
  requireRole('patient'),
  loadAppointment,
  requireAppointmentAccess,
  cancelAppointment,
);
appointmentsRouter.post(
  '/:id/cancel',
  requireRole('patient'),
  loadAppointment,
  requireAppointmentAccess,
  cancelAppointment,
);
appointmentsRouter.patch(
  '/:id/status',
  requireRole('operator', 'admin'),
  loadAppointment,
  requireAppointmentAccess,
  validate({ body: appointmentStatusUpdateSchema }),
  updateAppointment,
);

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
  validate({ body: appointmentUpdateSchema }),
  updateAppointment,
);

appointmentsRouter.delete(
  '/:id',
  requireRole('admin'),
  loadAppointment,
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

const consultationModeSchema = z.preprocess(
  (value) => normalizeConsultationMode(value),
  z.enum(['in_person', 'online']),
);

const slotDateSchema = z
  .string()
  .trim()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid date')
  .transform((value) => normalizeSlotDate(value));

const slotTimeSchema = z
  .string()
  .trim()
  .regex(TIME_PATTERN, 'Times must use HH:mm format');

const slotCreateSchema = z
  .object({
    date: slotDateSchema,
    startTime: slotTimeSchema,
    endTime: slotTimeSchema,
    consultationFee: z.number().min(0).optional(),
    consultationMode: consultationModeSchema.optional(),
    status: z.enum(['available', 'booked', 'cancelled', 'blocked']).optional(),
  })
  .refine((data) => data.endTime > data.startTime, {
    message: 'endTime must be later than startTime',
    path: ['endTime'],
  });

const slotUpdateSchema = z
  .object({
    date: slotDateSchema.optional(),
    startTime: slotTimeSchema.optional(),
    endTime: slotTimeSchema.optional(),
    consultationFee: z.number().min(0).optional(),
    consultationMode: consultationModeSchema.optional(),
    status: z.enum(['available', 'booked', 'cancelled', 'blocked']).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one slot field is required',
  });

function normalizeConsultationMode(
  value: unknown,
): 'in_person' | 'online' | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (
    ['in_person', 'offline', 'physical', 'inperson', 'face_to_face'].includes(
      normalized,
    )
  ) {
    return 'in_person';
  }

  if (
    ['online', 'video', 'virtual', 'telemedicine', 'remote'].includes(
      normalized,
    )
  ) {
    return 'online';
  }

  return undefined;
}

function normalizeSlotDate(value: unknown): Date {
  let parsed: Date;

  if (value instanceof Date) {
    parsed = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    parsed = new Date(value);
  } else {
    throw httpError(400, 'Invalid date');
  }

  if (Number.isNaN(parsed.getTime())) {
    throw httpError(400, 'Invalid date');
  }

  return new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()),
  );
}

function parseSlotQueryDate(value: unknown): Date | undefined {
  if (value === undefined) {
    return undefined;
  }
  return normalizeSlotDate(value);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

async function findPopulatedSlotById(id: string) {
  return AppointmentSlotModel.findById(id)
    .populate({
      path: 'doctor',
      populate: { path: 'user', select: 'name image' },
    })
    .lean();
}

async function getSessionDoctorProfile(
  req: Request,
): Promise<Record<string, unknown>> {
  if (!req.user) {
    throw httpError(401, 'Authentication required');
  }

  const doctor = await DoctorModel.findOne({
    user: new mongoose.Types.ObjectId(req.user.id),
  }).lean();

  if (!doctor) {
    throw httpError(404, 'Doctor profile not found');
  }

  return doctor as unknown as Record<string, unknown>;
}

function serializeSlot(slot: Record<string, unknown>) {
  const rawDoctor = slot.doctor;
  const populatedDoctor =
    rawDoctor &&
    typeof rawDoctor === 'object' &&
    !Array.isArray(rawDoctor) &&
    'specialization' in rawDoctor
      ? (rawDoctor as Record<string, unknown>)
      : null;
  const populatedUser =
    populatedDoctor && isPopulatedRecord(populatedDoctor.user)
      ? populatedDoctor.user
      : null;
  const doctorId = populatedDoctor
    ? String(populatedDoctor._id)
    : rawDoctor
      ? String(rawDoctor)
      : null;
  const verificationStatus =
    typeof populatedDoctor?.verificationStatus === 'string'
      ? populatedDoctor.verificationStatus
      : undefined;

  return {
    id: String(slot._id),
    doctor: doctorId,
    doctorId,
    doctorProfile: populatedDoctor
      ? {
          id: String(populatedDoctor._id),
          userId: populatedUser
            ? String(populatedUser._id)
            : populatedDoctor.user
              ? String(populatedDoctor.user)
              : null,
          name: populatedUser?.name ?? null,
          image: populatedUser?.image ?? null,
          specialization: populatedDoctor.specialization ?? null,
          specialty: populatedDoctor.specialization ?? null,
          location: populatedDoctor.location ?? null,
          consultationFee: populatedDoctor.consultationFee ?? null,
          verificationStatus: verificationStatus ?? null,
          isVerified: verificationStatus === 'verified',
        }
      : null,
    date: slot.date ?? null,
    startTime: slot.startTime ?? null,
    endTime: slot.endTime ?? null,
    consultationFee:
      slot.consultationFee ?? populatedDoctor?.consultationFee ?? null,
    consultationMode: slot.consultationMode ?? 'in_person',
    status: slot.status ?? 'available',
    createdAt: slot.createdAt ?? null,
    updatedAt: slot.updatedAt ?? null,
  };
}

async function hasSlotOverlap(params: {
  doctorId: unknown;
  date: Date;
  startTime: string;
  endTime: string;
  excludeSlotId?: string;
}): Promise<boolean> {
  const filter: Record<string, unknown> = {
    doctor: params.doctorId,
    date: params.date,
    status: { $ne: 'cancelled' },
    startTime: { $lt: params.endTime },
    endTime: { $gt: params.startTime },
  };

  if (params.excludeSlotId) {
    filter._id = { $ne: params.excludeSlotId };
  }

  return Boolean(await AppointmentSlotModel.exists(filter));
}

function buildSlotListFilter(
  req: Request,
): mongoose.QueryFilter<AppointmentSlot> {
  const filter: mongoose.QueryFilter<AppointmentSlot> = {};

  const doctorParam = getQueryString(req.query.doctor ?? req.query.doctorId);
  if (doctorParam !== undefined) {
    if (!mongoose.isValidObjectId(doctorParam)) {
      throw httpError(400, 'Invalid doctor id');
    }
    filter.doctor = new mongoose.Types.ObjectId(doctorParam);
  }

  const date = parseSlotQueryDate(req.query.date);
  if (date) {
    filter.date = date;
  }

  const modeRaw = getQueryString(
    req.query.consultationMode ?? req.query.mode,
  );
  if (modeRaw !== undefined) {
    const mode = normalizeConsultationMode(modeRaw);
    if (!mode) {
      throw httpError(400, 'Invalid consultation mode');
    }
    filter.consultationMode = mode;
  }

  if (req.query.status !== undefined) {
    if (!isSlotStatus(req.query.status)) {
      throw httpError(400, 'Invalid slot status');
    }
    filter.status = req.query.status;
  }

  return filter;
}

async function listSlots(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const filter = buildSlotListFilter(req);

    if (req.user!.role === 'patient') {
      filter.status = 'available';
    }

    const slots = await AppointmentSlotModel.find(filter)
      .populate({
        path: 'doctor',
        populate: { path: 'user', select: 'name image' },
      })
      .sort({ date: 1, startTime: 1 })
      .limit(200)
      .lean();

    res.status(200).json({
      success: true,
      count: slots.length,
      slots: slots.map((slot) =>
        serializeSlot(slot as unknown as Record<string, unknown>),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function listMySlots(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctor = await getSessionDoctorProfile(req);
    const filter = buildSlotListFilter(req);
    filter.doctor = doctor._id as mongoose.Types.ObjectId;

    const slots = await AppointmentSlotModel.find(filter)
      .populate({
        path: 'doctor',
        populate: { path: 'user', select: 'name image' },
      })
      .sort({ date: 1, startTime: 1 })
      .limit(200)
      .lean();

    res.status(200).json({
      success: true,
      count: slots.length,
      slots: slots.map((slot) =>
        serializeSlot(slot as unknown as Record<string, unknown>),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function createSlot(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctor = await getSessionDoctorProfile(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const date = body.date as Date;
    const startTime = body.startTime as string;
    const endTime = body.endTime as string;

    if (endTime <= startTime) {
      next(httpError(400, 'endTime must be later than startTime'));
      return;
    }

    const consultationFee =
      typeof body.consultationFee === 'number'
        ? body.consultationFee
        : Number(doctor.consultationFee ?? 0);
    const consultationMode = (
      typeof body.consultationMode === 'string'
        ? body.consultationMode
        : 'in_person'
    ) as 'in_person' | 'online';
    const status: SlotStatus = isSlotStatus(body.status)
      ? body.status
      : 'available';

    if (status !== 'cancelled') {
      const conflict = await hasSlotOverlap({
        doctorId: doctor._id,
        date,
        startTime,
        endTime,
      });
      if (conflict) {
        next(
          httpError(
            409,
            'Slot overlaps with an existing slot for this doctor',
          ),
        );
        return;
      }
    }

    const slot = await AppointmentSlotModel.create({
      doctor: new mongoose.Types.ObjectId(String(doctor._id)),
      date,
      startTime,
      endTime,
      consultationFee,
      consultationMode,
      status,
    } as unknown as Partial<AppointmentSlot>);

    const populated = await findPopulatedSlotById(String(slot._id));

    res.status(201).json({
      success: true,
      message: 'Slot created successfully',
      slot: serializeSlot(populated as unknown as Record<string, unknown>),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      next(
        httpError(409, 'A slot with this start time already exists'),
      );
      return;
    }
    next(error);
  }
}

async function getSlotById(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid slot id'));
      return;
    }

    const slot = await findPopulatedSlotById(id);
    if (!slot) {
      next(httpError(404, 'Slot not found'));
      return;
    }

    if (req.user!.role === 'patient' && slot.status !== 'available') {
      next(httpError(404, 'Slot not found'));
      return;
    }

    res.status(200).json({
      success: true,
      slot: serializeSlot(slot as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function loadSlot(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid slot id'));
      return;
    }

    const slot = await AppointmentSlotModel.findById(id).lean();
    if (!slot) {
      next(httpError(404, 'Slot not found'));
      return;
    }

    res.locals.slot = slot;
    next();
  } catch (error) {
    next(error);
  }
}

async function requireSlotOwnerOrAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    const slot = res.locals.slot as { doctor?: unknown } | undefined;
    if (!slot) {
      next(httpError(404, 'Slot not found'));
      return;
    }

    if (req.user.role === 'admin') {
      next();
      return;
    }

    const doctor = await getSessionDoctorProfile(req);
    if (String(slot.doctor) !== String(doctor._id)) {
      next(httpError(403, 'You can only manage your own slots'));
      return;
    }

    res.locals.sessionDoctor = doctor;
    next();
  } catch (error) {
    next(error);
  }
}

async function updateSlot(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const rawId = req.params.id;
    if (typeof rawId !== 'string' || !mongoose.isValidObjectId(rawId)) {
      next(httpError(400, 'Invalid slot id'));
      return;
    }
    const id = rawId;
    const existing = res.locals.slot as Record<string, unknown>;
    const body = (req.body ?? {}) as Record<string, unknown>;

    const finalDate =
      body.date !== undefined ? (body.date as Date) : (existing.date as Date);
    const finalStart =
      body.startTime !== undefined
        ? (body.startTime as string)
        : (existing.startTime as string);
    const finalEnd =
      body.endTime !== undefined
        ? (body.endTime as string)
        : (existing.endTime as string);
    const finalStatus =
      body.status !== undefined
        ? (body.status as string)
        : typeof existing.status === 'string'
          ? existing.status
          : 'available';

    if (finalEnd <= finalStart) {
      next(httpError(400, 'endTime must be later than startTime'));
      return;
    }

    const updates: Record<string, unknown> = {};
    if (body.date !== undefined) updates.date = finalDate;
    if (body.startTime !== undefined) updates.startTime = finalStart;
    if (body.endTime !== undefined) updates.endTime = finalEnd;
    if (body.consultationFee !== undefined) {
      updates.consultationFee = body.consultationFee;
    }
    if (body.consultationMode !== undefined) {
      updates.consultationMode = body.consultationMode;
    }
    if (body.status !== undefined) updates.status = finalStatus;

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid fields to update'));
      return;
    }

    if (finalStatus !== 'cancelled') {
      const conflict = await hasSlotOverlap({
        doctorId: existing.doctor,
        date: finalDate,
        startTime: finalStart,
        endTime: finalEnd,
        excludeSlotId: id,
      });

      if (conflict) {
        next(
          httpError(
            409,
            'Slot overlaps with an existing slot for this doctor',
          ),
        );
        return;
      }
    }

    const slot = await AppointmentSlotModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    )
      .populate({
        path: 'doctor',
        populate: { path: 'user', select: 'name image' },
      })
      .lean();

    if (!slot) {
      next(httpError(404, 'Slot not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Slot updated successfully',
      slot: serializeSlot(slot as unknown as Record<string, unknown>),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      next(
        httpError(409, 'A slot with this start time already exists'),
      );
      return;
    }
    next(error);
  }
}

async function deleteSlot(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    const slot = await AppointmentSlotModel.findByIdAndDelete(id).lean();
    if (!slot) {
      next(httpError(404, 'Slot not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Slot deleted successfully',
      slot: serializeSlot(slot as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

const slotsRouter = express.Router();

slotsRouter.use(requireAuth);
slotsRouter.get('/', listSlots);
slotsRouter.get(
  '/me',
  requireRole('operator', 'admin'),
  listMySlots,
);
slotsRouter.post(
  '/',
  requireRole('operator', 'admin'),
  validate({ body: slotCreateSchema }),
  createSlot,
);
slotsRouter.get('/:id', getSlotById);
slotsRouter.patch(
  '/:id',
  requireRole('operator', 'admin'),
  loadSlot,
  requireSlotOwnerOrAdmin,
  validate({ body: slotUpdateSchema }),
  updateSlot,
);
slotsRouter.delete(
  '/:id',
  requireRole('operator', 'admin'),
  loadSlot,
  requireSlotOwnerOrAdmin,
  deleteSlot,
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

const departmentCreateSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    description: z.string().trim().max(1000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const departmentUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one department field is required',
  });

const objectIdSchema = z
  .string()
  .trim()
  .refine((value) => mongoose.isValidObjectId(value), 'Invalid id');

const conditionListSchema = z.preprocess(
  (value) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : value,
  z.array(z.string().trim().min(1).max(100)).max(50),
);

const doctorProfileFields = {
  department: objectIdSchema.optional(),
  specialization: z.string().trim().min(2).max(100).optional(),
  specialty: z.string().trim().min(2).max(100).optional(),
  qualification: z.string().trim().max(200).nullable().optional(),
  experienceYears: z.number().min(0).max(80).optional(),
  experience: z.number().min(0).max(80).optional(),
  consultationFee: z.number().min(0).optional(),
  location: z.string().trim().max(200).nullable().optional(),
  bio: z.string().trim().max(1000).nullable().optional(),
  licenseNumber: z.string().trim().max(100).nullable().optional(),
  licenseUrl: z.string().trim().max(2048).nullable().optional(),
  licenseDocumentUrl: z.string().trim().max(2048).nullable().optional(),
  certificateUrl: z.string().trim().max(2048).nullable().optional(),
  medicalConditions: conditionListSchema.optional(),
  conditions: conditionListSchema.optional(),
  isAvailable: z.boolean().optional(),
};

const doctorProfileCreateSchema = z
  .object({
    ...doctorProfileFields,
    department: objectIdSchema,
    consultationFee: z.number().min(0),
  })
  .strict()
  .refine(
    (data) =>
      data.specialization !== undefined || data.specialty !== undefined,
    { message: 'specialization or specialty is required' },
  );

const doctorProfileUpdateSchema = z
  .object(doctorProfileFields)
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one doctor profile field is required',
  });

const doctorVerificationSchema = z
  .object({
    verificationStatus: z
      .enum(['pending', 'verified', 'rejected'])
      .optional(),
    isVerified: z.boolean().optional(),
    isFeatured: z.boolean().optional(),
    verificationNote: z.string().trim().max(1000).nullable().optional(),
    rejectionReason: z.string().trim().max(1000).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one verification field is required',
  });

const adminDoctorUpdateSchema = z
  .object({
    ...doctorProfileFields,
    verificationStatus: z
      .enum(['pending', 'verified', 'rejected'])
      .optional(),
    isVerified: z.boolean().optional(),
    isFeatured: z.boolean().optional(),
    verificationNote: z.string().trim().max(1000).nullable().optional(),
    rejectionReason: z.string().trim().max(1000).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one doctor profile field is required',
  });

function validateDoctorUpdate(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    next(httpError(401, 'Authentication required'));
    return;
  }

  const schema =
    req.user.role === 'admin'
      ? adminDoctorUpdateSchema
      : doctorProfileUpdateSchema;
  const parsed = schema.safeParse(req.body ?? {});

  if (!parsed.success) {
    next(httpError(400, formatZodError(parsed.error)));
    return;
  }

  req.body = parsed.data;
  next();
}

function getQueryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

function parseBooleanQuery(value: unknown, name: string): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === 'true' || value === '1') {
    return true;
  }
  if (value === 'false' || value === '0') {
    return false;
  }
  throw httpError(400, `Invalid ${name} query value`);
}

function parseLimitQuery(
  value: unknown,
  fallback: number,
  max = 100,
): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== 'string') {
    throw httpError(400, 'Invalid limit');
  }

  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw httpError(400, `limit must be an integer between 1 and ${max}`);
  }
  return limit;
}

function parsePageQuery(value: unknown): number {
  if (value === undefined) {
    return 1;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw httpError(400, 'Invalid page');
  }

  const page = Number(value);
  if (!Number.isInteger(page) || page < 1) {
    throw httpError(400, 'page must be a positive integer');
  }
  return page;
}

function parseNonNegativeNumberQuery(
  value: unknown,
  name: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw httpError(400, `Invalid ${name}`);
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw httpError(400, `${name} must be a non-negative number`);
  }
  return parsed;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPopulatedRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'name' in value
  );
}

function serializeDepartment(department: Record<string, unknown>) {
  return {
    id: String(department._id),
    name: department.name ?? null,
    description: department.description ?? null,
    isActive: department.isActive ?? true,
    createdAt: department.createdAt ?? null,
    updatedAt: department.updatedAt ?? null,
  };
}

function serializeDoctor(doctor: Record<string, unknown>) {
  const populatedUser = isPopulatedRecord(doctor.user) ? doctor.user : null;
  const populatedDepartment = isPopulatedRecord(doctor.department)
    ? doctor.department
    : null;
  const verificationStatus =
    typeof doctor.verificationStatus === 'string'
      ? doctor.verificationStatus
      : 'pending';

  return {
    id: String(doctor._id),
    userId: populatedUser
      ? String(populatedUser._id)
      : doctor.user
        ? String(doctor.user)
        : null,
    name: populatedUser?.name ?? null,
    image: populatedUser?.image ?? null,
    user: populatedUser
      ? {
          id: String(populatedUser._id),
          name: populatedUser.name ?? null,
          email: populatedUser.email ?? null,
          phone: populatedUser.phone ?? null,
          image: populatedUser.image ?? null,
        }
      : null,
    department: populatedDepartment
      ? {
          id: String(populatedDepartment._id),
          name: populatedDepartment.name ?? null,
        }
      : null,
    departmentId: populatedDepartment
      ? String(populatedDepartment._id)
      : doctor.department
        ? String(doctor.department)
        : null,
    specialization: doctor.specialization ?? null,
    specialty: doctor.specialization ?? null,
    qualification: doctor.qualification ?? null,
    licenseNumber: doctor.licenseNumber ?? null,
    licenseDocumentUrl: doctor.licenseDocumentUrl ?? null,
    licenseUrl: doctor.licenseDocumentUrl ?? null,
    certificateUrl: doctor.certificateUrl ?? null,
    verificationNote: doctor.verificationNote ?? null,
    experienceYears: doctor.experienceYears ?? 0,
    experience: doctor.experienceYears ?? 0,
    consultationFee: doctor.consultationFee ?? 0,
    location: doctor.location ?? null,
    bio: doctor.bio ?? null,
    medicalConditions: Array.isArray(doctor.medicalConditions)
      ? doctor.medicalConditions
      : [],
    conditions: Array.isArray(doctor.medicalConditions)
      ? doctor.medicalConditions
      : [],
    isAvailable: doctor.isAvailable ?? true,
    verificationStatus,
    isVerified: verificationStatus === 'verified',
    isFeatured: doctor.isFeatured ?? false,
    createdAt: doctor.createdAt ?? null,
    updatedAt: doctor.updatedAt ?? null,
  };
}

async function assertActiveDepartment(
  value: unknown,
): Promise<mongoose.Types.ObjectId> {
  if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) {
    throw httpError(400, 'Invalid department id');
  }

  const exists = await DepartmentModel.exists({
    _id: value,
    isActive: true,
  });
  if (!exists) {
    throw httpError(400, 'Department not found or inactive');
  }

  return new mongoose.Types.ObjectId(value);
}

async function buildDoctorProfileUpdates(
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const updates: Record<string, unknown> = {};

  if (body.department !== undefined) {
    updates.department = await assertActiveDepartment(body.department);
  }

  const specialization =
    body.specialization !== undefined ? body.specialization : body.specialty;
  if (specialization !== undefined) {
    updates.specialization = specialization;
  }

  if (body.qualification !== undefined) {
    updates.qualification = body.qualification;
  }

  const experience =
    body.experienceYears !== undefined ? body.experienceYears : body.experience;
  if (experience !== undefined) {
    updates.experienceYears = experience;
  }

  if (body.consultationFee !== undefined) {
    updates.consultationFee = body.consultationFee;
  }
  if (body.location !== undefined) {
    updates.location = body.location;
  }
  if (body.bio !== undefined) {
    updates.bio = body.bio;
  }
  if (body.licenseNumber !== undefined) {
    updates.licenseNumber = body.licenseNumber;
  }
  const licenseDocumentUrl =
    body.licenseDocumentUrl !== undefined
      ? body.licenseDocumentUrl
      : body.licenseUrl;
  if (licenseDocumentUrl !== undefined) {
    updates.licenseDocumentUrl = licenseDocumentUrl;
  }
  if (body.certificateUrl !== undefined) {
    updates.certificateUrl = body.certificateUrl;
  }
  if (body.verificationNote !== undefined) {
    updates.verificationNote = body.verificationNote;
  } else if (body.rejectionReason !== undefined) {
    updates.verificationNote = body.rejectionReason;
  }
  const medicalConditions =
    body.medicalConditions !== undefined
      ? body.medicalConditions
      : body.conditions;
  if (medicalConditions !== undefined) {
    updates.medicalConditions = medicalConditions;
  }
  if (body.isAvailable !== undefined) {
    updates.isAvailable = body.isAvailable;
  }

  return updates;
}

async function findPopulatedDoctorById(id: string) {
  return DoctorModel.findById(id)
    .populate('user', 'name image')
    .populate('department', 'name description')
    .lean();
}

async function findPopulatedDoctorByUserId(userId: string) {
  return DoctorModel.findOne({ user: new mongoose.Types.ObjectId(userId) })
    .populate('user', 'name image')
    .populate('department', 'name description')
    .lean();
}

function getDoctorIdParam(req: Request): string | null {
  const id = req.params.id ?? req.params.doctorId;
  return typeof id === 'string' && mongoose.isValidObjectId(id) ? id : null;
}

async function createDoctorProfileForUser(
  userId: string,
  body: Record<string, unknown>,
) {
  const updates = await buildDoctorProfileUpdates(body);

  if (
    updates.department === undefined ||
    updates.specialization === undefined ||
    updates.consultationFee === undefined
  ) {
    throw httpError(
      400,
      'department, specialization, and consultationFee are required',
    );
  }

  const payload: Record<string, unknown> = {
    user: new mongoose.Types.ObjectId(userId),
    department: updates.department,
    specialization: updates.specialization,
    experienceYears: updates.experienceYears ?? 0,
    consultationFee: updates.consultationFee,
    isAvailable: updates.isAvailable ?? true,
    verificationStatus: 'pending',
    isFeatured: false,
  };

  if (updates.qualification !== undefined) {
    payload.qualification = updates.qualification;
  }
  if (updates.location !== undefined) {
    payload.location = updates.location;
  }
  if (updates.bio !== undefined) {
    payload.bio = updates.bio;
  }
  if (updates.licenseNumber !== undefined) {
    payload.licenseNumber = updates.licenseNumber;
  }
  if (updates.licenseDocumentUrl !== undefined) {
    payload.licenseDocumentUrl = updates.licenseDocumentUrl;
  }
  if (updates.certificateUrl !== undefined) {
    payload.certificateUrl = updates.certificateUrl;
  }
  if (updates.medicalConditions !== undefined) {
    payload.medicalConditions = updates.medicalConditions;
  }

  const doctor = await DoctorModel.create(
    payload as unknown as Partial<Doctor>,
  );
  return findPopulatedDoctorById(String(doctor._id));
}

async function updateDoctorProfileRecord(
  doctorId: string,
  existing: Record<string, unknown>,
  body: Record<string, unknown>,
  isAdmin: boolean,
) {
  const updates = await buildDoctorProfileUpdates(body);

  if (isAdmin) {
    if (body.verificationStatus !== undefined) {
      updates.verificationStatus = body.verificationStatus;
    } else if (typeof body.isVerified === 'boolean') {
      updates.verificationStatus = body.isVerified ? 'verified' : 'pending';
    }

    if (body.isFeatured !== undefined) {
      updates.isFeatured = body.isFeatured;
    }

    const finalStatus = String(
      updates.verificationStatus ??
        existing.verificationStatus ??
        'pending',
    );
    if (updates.isFeatured === true && finalStatus !== 'verified') {
      throw httpError(400, 'Only verified doctors can be featured');
    }
  }

  if (Object.keys(updates).length === 0) {
    throw httpError(400, 'No valid doctor profile fields to update');
  }

  const doctor = await DoctorModel.findByIdAndUpdate(
    doctorId,
    { $set: updates },
    { returnDocument: 'after', runValidators: true },
  )
    .populate('user', 'name image')
    .populate('department', 'name description')
    .lean();

  if (!doctor) {
    throw httpError(404, 'Doctor profile not found');
  }

  return doctor;
}

const DOCTOR_SORT_FIELDS: Record<string, string> = {
  consultationfee: 'consultationFee',
  consultation_fee: 'consultationFee',
  fee: 'consultationFee',
  experienceyears: 'experienceYears',
  experience_years: 'experienceYears',
  experience: 'experienceYears',
  createdat: 'createdAt',
  created_at: 'createdAt',
  updatedat: 'updatedAt',
  updated_at: 'updatedAt',
  isfeatured: 'isFeatured',
  is_featured: 'isFeatured',
  verificationstatus: 'verificationStatus',
  verification_status: 'verificationStatus',
  specialization: 'specialization',
  specialty: 'specialization',
};

async function listDoctors(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const filter: mongoose.QueryFilter<Doctor> = {};

    const departmentId = getQueryString(req.query.departmentId);
    if (departmentId !== undefined) {
      if (!mongoose.isValidObjectId(departmentId)) {
        next(httpError(400, 'Invalid department id'));
        return;
      }
      filter.department = new mongoose.Types.ObjectId(departmentId);
    } else {
      const department = getQueryString(
        req.query.department ?? req.query.departmentName,
      );
      if (department) {
        if (mongoose.isValidObjectId(department)) {
          filter.department = new mongoose.Types.ObjectId(department);
        } else {
          const matchingDepartments = await DepartmentModel.find({
            name: { $regex: escapeRegExp(department), $options: 'i' },
          })
            .select('_id')
            .lean();
          filter.department = {
            $in: matchingDepartments.map((item) => item._id),
          };
        }
      }
    }

    const specialty = getQueryString(
      req.query.specialty ??
        req.query.specialization ??
        req.query.speciality,
    );
    if (specialty) {
      filter.specialization = {
        $regex: escapeRegExp(specialty),
        $options: 'i',
      };
    }

    const condition = getQueryString(
      req.query.condition ??
        req.query.medicalCondition ??
        req.query.medicalConditions,
    );
    if (condition) {
      filter.medicalConditions = {
        $regex: escapeRegExp(condition),
        $options: 'i',
      };
    }

    const location = getQueryString(req.query.location);
    if (location) {
      filter.location = {
        $regex: escapeRegExp(location),
        $options: 'i',
      };
    }

    const search = getQueryString(req.query.search ?? req.query.q);
    if (search) {
      const pattern = {
        $regex: escapeRegExp(search),
        $options: 'i',
      };
      filter.$or = [
        { specialization: pattern },
        { location: pattern },
        { bio: pattern },
        { medicalConditions: pattern },
      ];
    }

    const minFee = parseNonNegativeNumberQuery(
      req.query.minFee ?? req.query.minConsultationFee,
      'minFee',
    );
    const maxFee = parseNonNegativeNumberQuery(
      req.query.maxFee ?? req.query.maxConsultationFee,
      'maxFee',
    );
    if (minFee !== undefined && maxFee !== undefined && minFee > maxFee) {
      next(httpError(400, 'minFee cannot be greater than maxFee'));
      return;
    }
    if (minFee !== undefined || maxFee !== undefined) {
      filter.consultationFee = {
        ...(minFee !== undefined ? { $gte: minFee } : {}),
        ...(maxFee !== undefined ? { $lte: maxFee } : {}),
      };
    }

    const verified = parseBooleanQuery(req.query.verified, 'verified');
    if (verified === true) {
      filter.verificationStatus = 'verified';
    } else if (verified === false) {
      filter.verificationStatus = { $ne: 'verified' };
    }

    const featured = parseBooleanQuery(req.query.featured, 'featured');
    if (featured === true) {
      filter.isFeatured = true;
      filter.verificationStatus = 'verified';
    } else if (featured === false) {
      filter.isFeatured = false;
    }

    const available = parseBooleanQuery(
      req.query.available ?? req.query.isAvailable,
      'available',
    );
    if (available !== undefined) {
      filter.isAvailable = available;
    }

    let sort: Record<string, 1 | -1> = { isFeatured: -1, createdAt: -1 };
    const sortRaw = getQueryString(req.query.sortBy ?? req.query.sort);
    if (sortRaw) {
      let rawField = sortRaw;
      let requestedOrder = getQueryString(
        req.query.order ?? req.query.sortOrder,
      )?.toLowerCase();

      if (rawField.includes(':')) {
        const [fieldPart, orderPart] = rawField.split(':');
        rawField = fieldPart?.trim() ?? '';
        requestedOrder =
          requestedOrder ?? orderPart?.trim().toLowerCase();
      } else if (rawField.startsWith('-')) {
        rawField = rawField.slice(1).trim();
        requestedOrder = requestedOrder ?? 'desc';
      }

      const sortField = DOCTOR_SORT_FIELDS[rawField.toLowerCase()];
      if (!sortField) {
        next(httpError(400, 'Invalid sort field'));
        return;
      }

      let direction: 1 | -1;
      if (requestedOrder === undefined || requestedOrder === 'asc') {
        direction = 1;
      } else if (requestedOrder === 'desc') {
        direction = -1;
      } else {
        next(httpError(400, 'order must be asc or desc'));
        return;
      }

      sort =
        sortField === 'createdAt'
          ? { createdAt: direction }
          : { [sortField]: direction, createdAt: -1 };
    }

    const page = parsePageQuery(req.query.page);
    const limit = parseLimitQuery(req.query.limit, 10);
    const skip = (page - 1) * limit;

    const [total, doctors] = await Promise.all([
      DoctorModel.countDocuments(filter),
      DoctorModel.find(filter)
        .populate('user', 'name image')
        .populate('department', 'name description')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    res.status(200).json({
      success: true,
      count: doctors.length,
      page,
      limit,
      total,
      totalPages,
      pagination: {
        page,
        limit,
        skip,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1 && totalPages > 0,
      },
      doctors: doctors.map((doctor) =>
        serializeDoctor(doctor as unknown as Record<string, unknown>),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function listFeaturedDoctors(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const limit = parseLimitQuery(req.query.limit, 12);

    const doctors = await DoctorModel.find({
      verificationStatus: 'verified',
    })
      .populate('user', 'name image')
      .populate('department', 'name description')
      .sort({ isFeatured: -1, createdAt: -1 })
      .limit(limit)
      .lean();

    res.status(200).json({
      success: true,
      count: doctors.length,
      doctors: doctors.map((doctor) =>
        serializeDoctor(doctor as unknown as Record<string, unknown>),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function getDoctorById(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    let doctor = await findPopulatedDoctorById(id);
    if (!doctor) {
      doctor = await findPopulatedDoctorByUserId(id);
    }

    if (!doctor) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    res.status(200).json({
      success: true,
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function getMyDoctorProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctor = await findPopulatedDoctorByUserId(req.user!.id);
    if (!doctor) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    res.status(200).json({
      success: true,
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function createMyDoctorProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const existing = await DoctorModel.exists({
      user: new mongoose.Types.ObjectId(req.user!.id),
    });
    if (existing) {
      next(httpError(409, 'Doctor profile already exists'));
      return;
    }

    const doctor = await createDoctorProfileForUser(
      req.user!.id,
      req.body as Record<string, unknown>,
    );

    res.status(201).json({
      success: true,
      message: 'Doctor profile created successfully',
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function updateMyDoctorProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const existing = await DoctorModel.findOne({
      user: new mongoose.Types.ObjectId(req.user!.id),
    }).lean();
    if (!existing) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    const doctor = await updateDoctorProfileRecord(
      String(existing._id),
      existing as unknown as Record<string, unknown>,
      req.body as Record<string, unknown>,
      false,
    );

    res.status(200).json({
      success: true,
      message: 'Doctor profile updated successfully',
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function upsertMyDoctorProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = new mongoose.Types.ObjectId(req.user!.id);
    const existing = await DoctorModel.findOne({ user: userId }).lean();

    if (!existing) {
      const doctor = await createDoctorProfileForUser(
        req.user!.id,
        req.body as Record<string, unknown>,
      );
      res.status(201).json({
        success: true,
        message: 'Doctor profile created successfully',
        doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
      });
      return;
    }

    const doctor = await updateDoctorProfileRecord(
      String(existing._id),
      existing as unknown as Record<string, unknown>,
      req.body as Record<string, unknown>,
      false,
    );

    res.status(200).json({
      success: true,
      message: 'Doctor profile updated successfully',
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function loadDoctor(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = getDoctorIdParam(req);
    if (!id) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    const doctor = await DoctorModel.findById(id).lean();
    if (!doctor) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    res.locals.doctor = doctor;
    next();
  } catch (error) {
    next(error);
  }
}

function requireDoctorOwnerOrAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    next(httpError(401, 'Authentication required'));
    return;
  }

  if (req.user.role === 'admin') {
    next();
    return;
  }

  const doctor = res.locals.doctor as { user?: unknown } | undefined;
  if (!doctor) {
    next(httpError(404, 'Doctor profile not found'));
    return;
  }

  if (
    req.user.role === 'operator' &&
    String(doctor.user) === req.user.id
  ) {
    next();
    return;
  }

  next(httpError(403, 'You do not have permission to manage this doctor profile'));
}

async function updateDoctorProfile(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctorId = getDoctorIdParam(req);
    if (!doctorId) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    const existing =
      (res.locals.doctor as Record<string, unknown> | undefined) ??
      (await DoctorModel.findById(doctorId).lean());

    if (!existing) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    const doctor = await updateDoctorProfileRecord(
      doctorId,
      existing as Record<string, unknown>,
      req.body as Record<string, unknown>,
      req.user!.role === 'admin',
    );

    res.status(200).json({
      success: true,
      message: 'Doctor profile updated successfully',
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function verifyDoctor(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctorId = getDoctorIdParam(req);
    if (!doctorId) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    const existing = await DoctorModel.findById(doctorId).lean();
    if (!existing) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};
    let nextStatus: string =
      typeof existing.verificationStatus === 'string'
        ? existing.verificationStatus
        : 'pending';

    if (body.verificationStatus !== undefined) {
      nextStatus = body.verificationStatus as string;
      updates.verificationStatus = nextStatus;
    } else if (typeof body.isVerified === 'boolean') {
      nextStatus = body.isVerified ? 'verified' : 'pending';
      updates.verificationStatus = nextStatus;
    }

    if (body.isFeatured !== undefined) {
      updates.isFeatured = body.isFeatured;
    }
    if (body.verificationNote !== undefined) {
      updates.verificationNote = body.verificationNote;
    } else if (body.rejectionReason !== undefined) {
      updates.verificationNote = body.rejectionReason;
    }
    if (
      nextStatus !== 'verified' &&
      updates.isFeatured === undefined &&
      existing.isFeatured === true
    ) {
      updates.isFeatured = false;
    }

    if (updates.isFeatured === true && nextStatus !== 'verified') {
      next(httpError(400, 'Only verified doctors can be featured'));
      return;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid verification fields to update'));
      return;
    }

    const doctor = await DoctorModel.findByIdAndUpdate(
      doctorId,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    )
      .populate('user', 'name image')
      .populate('department', 'name description')
      .lean();

    res.status(200).json({
      success: true,
      message: 'Doctor verification updated successfully',
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function listDepartments(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const departments = await DepartmentModel.find({ isActive: true })
      .sort({ name: 1 })
      .lean();

    res.status(200).json({
      success: true,
      count: departments.length,
      departments: departments.map((department) =>
        serializeDepartment(department as unknown as Record<string, unknown>),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function listAllDepartments(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const departments = await DepartmentModel.find({})
      .sort({ name: 1 })
      .lean();

    res.status(200).json({
      success: true,
      count: departments.length,
      departments: departments.map((department) =>
        serializeDepartment(department as unknown as Record<string, unknown>),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function getDepartment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid department id'));
      return;
    }

    const department = await DepartmentModel.findOne({
      _id: id,
      isActive: true,
    }).lean();

    if (!department) {
      next(httpError(404, 'Department not found'));
      return;
    }

    res.status(200).json({
      success: true,
      department: serializeDepartment(
        department as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function createDepartment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = String(body.name);

    const existing = await DepartmentModel.exists({ name });
    if (existing) {
      next(httpError(409, 'Department name already exists'));
      return;
    }

    const payload: Record<string, unknown> = { name };
    if (body.description !== undefined) {
      payload.description = body.description;
    }
    if (body.isActive !== undefined) {
      payload.isActive = body.isActive;
    }

    const department = await DepartmentModel.create(
      payload as unknown as Partial<Department>,
    );

    res.status(201).json({
      success: true,
      message: 'Department created successfully',
      department: serializeDepartment(
        department.toObject() as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function updateDepartment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid department id'));
      return;
    }

    const existing = await DepartmentModel.findById(id).lean();
    if (!existing) {
      next(httpError(404, 'Department not found'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};

    if (body.name !== undefined) {
      if (body.name !== existing.name) {
        const duplicate = await DepartmentModel.exists({
          name: body.name,
          _id: { $ne: id },
        });
        if (duplicate) {
          next(httpError(409, 'Department name already exists'));
          return;
        }
      }
      updates.name = body.name;
    }
    if (body.description !== undefined) {
      updates.description = body.description;
    }
    if (body.isActive !== undefined) {
      updates.isActive = body.isActive;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid department fields to update'));
      return;
    }

    const department = await DepartmentModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    res.status(200).json({
      success: true,
      message: 'Department updated successfully',
      department: serializeDepartment(
        department as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function deleteDepartment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid department id'));
      return;
    }

    const department = await DepartmentModel.findByIdAndDelete(id).lean();
    if (!department) {
      next(httpError(404, 'Department not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Department deleted successfully',
      department: serializeDepartment(
        department as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

const doctorsRouter = express.Router();

doctorsRouter.get('/', listDoctors);
doctorsRouter.get('/search', listDoctors);
doctorsRouter.get('/featured', listFeaturedDoctors);
doctorsRouter.get(
  '/me',
  requireAuth,
  requireRole('operator', 'admin'),
  getMyDoctorProfile,
);
doctorsRouter.post(
  '/me',
  requireAuth,
  requireRole('operator'),
  validate({ body: doctorProfileCreateSchema }),
  createMyDoctorProfile,
);
doctorsRouter.patch(
  '/me',
  requireAuth,
  requireRole('operator'),
  validate({ body: doctorProfileUpdateSchema }),
  updateMyDoctorProfile,
);
doctorsRouter.put(
  '/me',
  requireAuth,
  requireRole('operator'),
  validate({ body: doctorProfileUpdateSchema }),
  upsertMyDoctorProfile,
);
doctorsRouter.patch(
  '/:id/verify',
  requireAuth,
  requireRole('admin'),
  validate({ body: doctorVerificationSchema }),
  verifyDoctor,
);
doctorsRouter.get('/:id', getDoctorById);
doctorsRouter.patch(
  '/:id',
  requireAuth,
  loadDoctor,
  requireDoctorOwnerOrAdmin,
  validateDoctorUpdate,
  updateDoctorProfile,
);

const departmentsRouter = express.Router();

departmentsRouter.get('/', listDepartments);
departmentsRouter.post(
  '/',
  requireAuth,
  requireRole('admin'),
  validate({ body: departmentCreateSchema }),
  createDepartment,
);
departmentsRouter.get('/:id', getDepartment);
departmentsRouter.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  validate({ body: departmentUpdateSchema }),
  updateDepartment,
);
departmentsRouter.delete(
  '/:id',
  requireAuth,
  requireRole('admin'),
  deleteDepartment,
);

const consultationObjectIdSchema = z
  .string()
  .trim()
  .refine((value) => mongoose.isValidObjectId(value), 'Invalid id');

const followUpDateSchema = z
  .string()
  .trim()
  .refine(
    (value) => !Number.isNaN(Date.parse(value)),
    'Invalid follow-up date',
  )
  .transform((value) => new Date(value))
  .nullable()
  .optional();

const consultationCreateSchema = z
  .object({
    appointmentId: consultationObjectIdSchema.optional(),
    appointment: consultationObjectIdSchema.optional(),
    chiefComplaint: z.string().trim().max(1000).nullable().optional(),
    symptoms: z.string().trim().max(1000).nullable().optional(),
    diagnosis: z.string().trim().min(2).max(2000),
    notes: z.string().trim().min(2).max(5000),
    followUpDate: followUpDateSchema,
  })
  .refine((data) => Boolean(data.appointmentId ?? data.appointment), {
    message: 'appointmentId is required',
  });

const consultationUpdateSchema = z
  .object({
    chiefComplaint: z.string().trim().max(1000).nullable().optional(),
    symptoms: z.string().trim().max(1000).nullable().optional(),
    diagnosis: z.string().trim().min(2).max(2000).optional(),
    notes: z.string().trim().min(2).max(5000).optional(),
    followUpDate: followUpDateSchema,
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one consultation field is required',
  });

const medicationInputSchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    dosage: z.string().trim().min(1).max(100),
    frequency: z.string().trim().min(1).max(100),
    duration: z.string().trim().min(1).max(100),
    instructions: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const prescriptionCreateSchema = z
  .object({
    appointmentId: consultationObjectIdSchema.optional(),
    appointment: consultationObjectIdSchema.optional(),
    medications: z.array(medicationInputSchema).min(1).optional(),
    medicines: z.array(medicationInputSchema).min(1).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((data) => Boolean(data.appointmentId ?? data.appointment), {
    message: 'appointmentId is required',
  })
  .refine(
    (data) =>
      (data.medications?.length ?? 0) > 0 ||
      (data.medicines?.length ?? 0) > 0,
    { message: 'At least one medication is required' },
  );

const prescriptionUpdateSchema = z
  .object({
    medications: z.array(medicationInputSchema).min(1).optional(),
    medicines: z.array(medicationInputSchema).min(1).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one prescription field is required',
  });

function serializeConsultationNote(note: Record<string, unknown>) {
  return {
    id: String(note._id),
    appointment: note.appointment ? String(note.appointment) : null,
    patient: note.patient ? String(note.patient) : null,
    doctor: note.doctor ? String(note.doctor) : null,
    chiefComplaint: note.chiefComplaint ?? null,
    symptoms: note.chiefComplaint ?? null,
    diagnosis: note.diagnosis ?? null,
    notes: note.notes ?? null,
    followUpDate: note.followUpDate ?? null,
    createdAt: note.createdAt ?? null,
    updatedAt: note.updatedAt ?? null,
  };
}

function serializePrescription(prescription: Record<string, unknown>) {
  const medications = Array.isArray(prescription.medications)
    ? (prescription.medications as Record<string, unknown>[]).map(
        (medication) => ({
          name: medication.name ?? null,
          dosage: medication.dosage ?? null,
          frequency: medication.frequency ?? null,
          duration: medication.duration ?? null,
          instructions: medication.instructions ?? null,
        }),
      )
    : [];

  return {
    id: String(prescription._id),
    appointment: prescription.appointment
      ? String(prescription.appointment)
      : null,
    patient: prescription.patient ? String(prescription.patient) : null,
    doctor: prescription.doctor ? String(prescription.doctor) : null,
    medications,
    medicines: medications,
    notes: prescription.notes ?? null,
    createdAt: prescription.createdAt ?? null,
    updatedAt: prescription.updatedAt ?? null,
  };
}

async function resolveOperatorAppointment(
  req: Request,
  appointmentIdRaw: unknown,
) {
  if (
    typeof appointmentIdRaw !== 'string' ||
    !mongoose.isValidObjectId(appointmentIdRaw)
  ) {
    throw httpError(400, 'Invalid appointment id');
  }

  const appointment = await AppointmentModel.findById(
    appointmentIdRaw,
  ).lean();
  if (!appointment) {
    throw httpError(404, 'Appointment not found');
  }

  const doctor = await getSessionDoctorProfile(req);
  if (String(appointment.doctor) !== String(doctor._id)) {
    throw httpError(
      403,
      'You do not have permission to manage this appointment',
    );
  }

  if (appointment.status === 'cancelled') {
    throw httpError(
      400,
      'Records cannot be added to a cancelled appointment',
    );
  }

  return { doctor, appointment };
}

async function loadConsultationNote(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid consultation id'));
      return;
    }

    const note = await ConsultationNoteModel.findById(id).lean();
    if (!note) {
      next(httpError(404, 'Consultation note not found'));
      return;
    }

    res.locals.consultation = note;
    next();
  } catch (error) {
    next(error);
  }
}

async function requireConsultationAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    const note = res.locals.consultation as
      | { patient?: unknown; doctor?: unknown }
      | undefined;
    if (!note) {
      next(httpError(404, 'Consultation note not found'));
      return;
    }

    if (req.user.role === 'admin') {
      next();
      return;
    }

    if (req.user.role === 'patient') {
      if (String(note.patient) !== req.user.id) {
        next(
          httpError(
            403,
            'You do not have permission to access this consultation note',
          ),
        );
        return;
      }
      next();
      return;
    }

    if (req.user.role === 'operator') {
      const doctor = await getSessionDoctorProfile(req);
      if (String(note.doctor) !== String(doctor._id)) {
        next(
          httpError(
            403,
            'You do not have permission to access this consultation note',
          ),
        );
        return;
      }
      next();
      return;
    }

    next(httpError(403, 'Insufficient permissions'));
  } catch (error) {
    next(error);
  }
}

async function loadPrescription(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid prescription id'));
      return;
    }

    const prescription = await PrescriptionModel.findById(id).lean();
    if (!prescription) {
      next(httpError(404, 'Prescription not found'));
      return;
    }

    res.locals.prescription = prescription;
    next();
  } catch (error) {
    next(error);
  }
}

async function requirePrescriptionAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      next(httpError(401, 'Authentication required'));
      return;
    }

    const prescription = res.locals.prescription as
      | { patient?: unknown; doctor?: unknown }
      | undefined;
    if (!prescription) {
      next(httpError(404, 'Prescription not found'));
      return;
    }

    if (req.user.role === 'admin') {
      next();
      return;
    }

    if (req.user.role === 'patient') {
      if (String(prescription.patient) !== req.user.id) {
        next(
          httpError(
            403,
            'You do not have permission to access this prescription',
          ),
        );
        return;
      }
      next();
      return;
    }

    if (req.user.role === 'operator') {
      const doctor = await getSessionDoctorProfile(req);
      if (String(prescription.doctor) !== String(doctor._id)) {
        next(
          httpError(
            403,
            'You do not have permission to access this prescription',
          ),
        );
        return;
      }
      next();
      return;
    }

    next(httpError(403, 'Insufficient permissions'));
  } catch (error) {
    next(error);
  }
}

async function listConsultationNotes(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    const filter: mongoose.QueryFilter<ConsultationNote> = {};

    if (user.role === 'patient') {
      filter.patient = new mongoose.Types.ObjectId(user.id);
    } else if (user.role === 'operator') {
      const doctor = await getSessionDoctorProfile(req);
      filter.doctor = new mongoose.Types.ObjectId(String(doctor._id));
    }

    const appointmentFilter = getQueryString(
      req.query.appointment ?? req.query.appointmentId,
    );
    if (appointmentFilter !== undefined) {
      if (!mongoose.isValidObjectId(appointmentFilter)) {
        next(httpError(400, 'Invalid appointment id'));
        return;
      }
      filter.appointment = new mongoose.Types.ObjectId(appointmentFilter);
    }

    const patientFilter = getQueryString(
      req.query.patient ?? req.query.patientId,
    );
    if (patientFilter !== undefined) {
      if (!mongoose.isValidObjectId(patientFilter)) {
        next(httpError(400, 'Invalid patient id'));
        return;
      }
      if (user.role === 'patient' && patientFilter !== user.id) {
        next(httpError(403, 'You can only view your own consultation records'));
        return;
      }
      filter.patient = new mongoose.Types.ObjectId(patientFilter);
    }

    const consultations = await ConsultationNoteModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    const serialized = consultations.map((note) =>
      serializeConsultationNote(note as unknown as Record<string, unknown>),
    );

    res.status(200).json({
      success: true,
      count: serialized.length,
      consultations: serialized,
      consultationNotes: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function listPrescriptions(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    const filter: mongoose.QueryFilter<Prescription> = {};

    if (user.role === 'patient') {
      filter.patient = new mongoose.Types.ObjectId(user.id);
    } else if (user.role === 'operator') {
      const doctor = await getSessionDoctorProfile(req);
      filter.doctor = new mongoose.Types.ObjectId(String(doctor._id));
    }

    const appointmentFilter = getQueryString(
      req.query.appointment ?? req.query.appointmentId,
    );
    if (appointmentFilter !== undefined) {
      if (!mongoose.isValidObjectId(appointmentFilter)) {
        next(httpError(400, 'Invalid appointment id'));
        return;
      }
      filter.appointment = new mongoose.Types.ObjectId(appointmentFilter);
    }

    const patientFilter = getQueryString(
      req.query.patient ?? req.query.patientId,
    );
    if (patientFilter !== undefined) {
      if (!mongoose.isValidObjectId(patientFilter)) {
        next(httpError(400, 'Invalid patient id'));
        return;
      }
      if (user.role === 'patient' && patientFilter !== user.id) {
        next(httpError(403, 'You can only view your own prescriptions'));
        return;
      }
      filter.patient = new mongoose.Types.ObjectId(patientFilter);
    }

    const prescriptions = await PrescriptionModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    res.status(200).json({
      success: true,
      count: prescriptions.length,
      prescriptions: prescriptions.map((prescription) =>
        serializePrescription(
          prescription as unknown as Record<string, unknown>,
        ),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function createConsultationNote(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { doctor, appointment } = await resolveOperatorAppointment(
      req,
      body.appointmentId ?? body.appointment,
    );

    const existing = await ConsultationNoteModel.exists({
      appointment: appointment._id,
    });
    if (existing) {
      next(
        httpError(
          409,
          'A consultation note already exists for this appointment',
        ),
      );
      return;
    }

    const payload: Record<string, unknown> = {
      appointment: new mongoose.Types.ObjectId(String(appointment._id)),
      doctor: new mongoose.Types.ObjectId(String(doctor._id)),
      patient: new mongoose.Types.ObjectId(String(appointment.patient)),
      diagnosis: body.diagnosis,
      notes: body.notes,
    };

    const chiefComplaint =
      body.chiefComplaint !== undefined ? body.chiefComplaint : body.symptoms;
    if (chiefComplaint !== undefined) {
      payload.chiefComplaint = chiefComplaint;
    }
    if (body.followUpDate !== undefined) {
      payload.followUpDate = body.followUpDate;
    }

    const note = await ConsultationNoteModel.create(
      payload as unknown as Partial<ConsultationNote>,
    );
    const serialized = serializeConsultationNote(
      note.toObject() as unknown as Record<string, unknown>,
    );

    res.status(201).json({
      success: true,
      message: 'Consultation note created successfully',
      consultation: serialized,
      consultationNote: serialized,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      next(
        httpError(
          409,
          'A consultation note already exists for this appointment',
        ),
      );
      return;
    }
    next(error);
  }
}

async function getConsultationNote(
  _req: Request,
  res: Response,
): Promise<void> {
  const serialized = serializeConsultationNote(
    res.locals.consultation as Record<string, unknown>,
  );
  res.status(200).json({
    success: true,
    consultation: serialized,
    consultationNote: serialized,
  });
}

async function updateConsultationNote(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid consultation id'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};
    const chiefComplaint =
      body.chiefComplaint !== undefined ? body.chiefComplaint : body.symptoms;

    if (chiefComplaint !== undefined) {
      updates.chiefComplaint = chiefComplaint;
    }
    if (body.diagnosis !== undefined) {
      updates.diagnosis = body.diagnosis;
    }
    if (body.notes !== undefined) {
      updates.notes = body.notes;
    }
    if (body.followUpDate !== undefined) {
      updates.followUpDate = body.followUpDate;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid consultation fields to update'));
      return;
    }

    const note = await ConsultationNoteModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!note) {
      next(httpError(404, 'Consultation note not found'));
      return;
    }

    const serialized = serializeConsultationNote(
      note as unknown as Record<string, unknown>,
    );
    res.status(200).json({
      success: true,
      message: 'Consultation note updated successfully',
      consultation: serialized,
      consultationNote: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function deleteConsultationNote(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid consultation id'));
      return;
    }

    const note = await ConsultationNoteModel.findByIdAndDelete(id).lean();
    if (!note) {
      next(httpError(404, 'Consultation note not found'));
      return;
    }

    const serialized = serializeConsultationNote(
      note as unknown as Record<string, unknown>,
    );
    res.status(200).json({
      success: true,
      message: 'Consultation note deleted successfully',
      consultation: serialized,
      consultationNote: serialized,
    });
  } catch (error) {
    next(error);
  }
}

function downloadConsultationNote(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  try {
    const note = res.locals.consultation as Record<string, unknown>;
    const format = (getQueryString(req.query.format) ?? 'txt').toLowerCase();

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="consultation-note-${String(note._id)}.json"`,
      );
      res
        .status(200)
        .send(
          JSON.stringify(serializeConsultationNote(note), null, 2),
        );
      return;
    }

    if (!['txt', 'text', 'md', 'markdown'].includes(format)) {
      next(httpError(400, 'Unsupported download format'));
      return;
    }

    const serialized = serializeConsultationNote(note);
    const followUpDate = serialized.followUpDate
      ? new Date(serialized.followUpDate as string | Date).toISOString()
      : 'N/A';
    const lines = [
      'WeCare Consultation Note',
      '========================',
      `Consultation ID: ${serialized.id}`,
      `Appointment ID: ${serialized.appointment ?? 'N/A'}`,
      `Patient ID: ${serialized.patient ?? 'N/A'}`,
      `Doctor ID: ${serialized.doctor ?? 'N/A'}`,
      `Chief Complaint / Symptoms: ${serialized.chiefComplaint ?? 'N/A'}`,
      `Diagnosis: ${serialized.diagnosis ?? 'N/A'}`,
      `Notes: ${serialized.notes ?? 'N/A'}`,
      `Follow-up Date: ${followUpDate}`,
      `Created At: ${serialized.createdAt ?? 'N/A'}`,
      `Updated At: ${serialized.updatedAt ?? 'N/A'}`,
    ];

    const isMarkdown = format === 'md' || format === 'markdown';
    res.setHeader(
      'Content-Type',
      isMarkdown
        ? 'text/markdown; charset=utf-8'
        : 'text/plain; charset=utf-8',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="consultation-note-${String(note._id)}.${isMarkdown ? 'md' : 'txt'}"`,
    );
    res.status(200).send(lines.join('\n'));
  } catch (error) {
    next(error);
  }
}

async function createPrescription(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { doctor, appointment } = await resolveOperatorAppointment(
      req,
      body.appointmentId ?? body.appointment,
    );

    const existing = await PrescriptionModel.exists({
      appointment: appointment._id,
    });
    if (existing) {
      next(
        httpError(
          409,
          'A prescription already exists for this appointment',
        ),
      );
      return;
    }

    const medications =
      body.medications !== undefined ? body.medications : body.medicines;
    const payload: Record<string, unknown> = {
      appointment: new mongoose.Types.ObjectId(String(appointment._id)),
      doctor: new mongoose.Types.ObjectId(String(doctor._id)),
      patient: new mongoose.Types.ObjectId(String(appointment.patient)),
      medications,
    };
    if (body.notes !== undefined) {
      payload.notes = body.notes;
    }

    const prescription = await PrescriptionModel.create(
      payload as unknown as Partial<Prescription>,
    );

    res.status(201).json({
      success: true,
      message: 'Prescription created successfully',
      prescription: serializePrescription(
        prescription.toObject() as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      next(
        httpError(
          409,
          'A prescription already exists for this appointment',
        ),
      );
      return;
    }
    next(error);
  }
}

function getPrescription(_req: Request, res: Response): void {
  res.status(200).json({
    success: true,
    prescription: serializePrescription(
      res.locals.prescription as Record<string, unknown>,
    ),
  });
}

async function updatePrescription(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid prescription id'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};
    const medications =
      body.medications !== undefined ? body.medications : body.medicines;

    if (medications !== undefined) {
      updates.medications = medications;
    }
    if (body.notes !== undefined) {
      updates.notes = body.notes;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid prescription fields to update'));
      return;
    }

    const prescription = await PrescriptionModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!prescription) {
      next(httpError(404, 'Prescription not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Prescription updated successfully',
      prescription: serializePrescription(
        prescription as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function deletePrescription(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid prescription id'));
      return;
    }

    const prescription = await PrescriptionModel.findByIdAndDelete(id).lean();
    if (!prescription) {
      next(httpError(404, 'Prescription not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Prescription deleted successfully',
      prescription: serializePrescription(
        prescription as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function getPatientHistory(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const patientId = req.params.patientId;
    if (
      typeof patientId !== 'string' ||
      !mongoose.isValidObjectId(patientId)
    ) {
      next(httpError(400, 'Invalid patient id'));
      return;
    }

    const patient = await UserModel.findById(patientId)
      .select('name email phone gender dateOfBirth address image')
      .lean();
    if (!patient) {
      next(httpError(404, 'Patient not found'));
      return;
    }

    const user = req.user!;
    if (user.role === 'patient') {
      if (String(patient._id) !== user.id) {
        next(
          httpError(
            403,
            'You do not have permission to access this patient history',
          ),
        );
        return;
      }
    } else if (user.role === 'operator') {
      const doctor = await getSessionDoctorProfile(req);
      const related = await AppointmentModel.exists({
        doctor: new mongoose.Types.ObjectId(String(doctor._id)),
        patient: new mongoose.Types.ObjectId(patientId),
      });
      if (!related) {
        next(
          httpError(
            403,
            'You do not have permission to access this patient history',
          ),
        );
        return;
      }
    } else if (user.role !== 'admin') {
      next(httpError(403, 'Insufficient permissions'));
      return;
    }

    const [appointments, consultations, prescriptions] = await Promise.all([
      AppointmentModel.find({
        patient: new mongoose.Types.ObjectId(patientId),
      })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      ConsultationNoteModel.find({
        patient: new mongoose.Types.ObjectId(patientId),
      })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      PrescriptionModel.find({
        patient: new mongoose.Types.ObjectId(patientId),
      })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
    ]);

    const serializedConsultations = consultations.map((note) =>
      serializeConsultationNote(note as unknown as Record<string, unknown>),
    );
    const serializedPrescriptions = prescriptions.map((prescription) =>
      serializePrescription(
        prescription as unknown as Record<string, unknown>,
      ),
    );

    const symptomLogs = [
      ...appointments
        .filter(
          (appointment) =>
            typeof appointment.reason === 'string' &&
            appointment.reason.trim().length > 0,
        )
        .map((appointment) => ({
          appointmentId: String(appointment._id),
          source: 'appointment',
          symptoms: appointment.reason,
          status: appointment.status,
          createdAt: appointment.createdAt ?? null,
        })),
      ...consultations
        .filter(
          (note) =>
            typeof note.chiefComplaint === 'string' &&
            note.chiefComplaint.trim().length > 0,
        )
        .map((note) => ({
          consultationId: String(note._id),
          appointmentId: String(note.appointment),
          source: 'consultation',
          symptoms: note.chiefComplaint,
          diagnosis: note.diagnosis,
          createdAt: note.createdAt ?? null,
        })),
    ];

    res.status(200).json({
      success: true,
      patient: {
        id: String(patient._id),
        name: patient.name ?? null,
        email: patient.email ?? null,
        phone: patient.phone ?? null,
        gender: patient.gender ?? null,
        dateOfBirth: patient.dateOfBirth ?? null,
        address: patient.address ?? null,
        image: patient.image ?? null,
      },
      appointments,
      consultations: serializedConsultations,
      consultationNotes: serializedConsultations,
      prescriptions: serializedPrescriptions,
      symptomLogs,
    });
  } catch (error) {
    next(error);
  }
}

const consultationsRouter = express.Router();

consultationsRouter.use(requireAuth);
consultationsRouter.get('/', listConsultationNotes);
consultationsRouter.post(
  '/',
  requireRole('operator'),
  validate({ body: consultationCreateSchema }),
  createConsultationNote,
);
consultationsRouter.get(
  '/:id/download',
  loadConsultationNote,
  requireConsultationAccess,
  downloadConsultationNote,
);
consultationsRouter.get(
  '/:id',
  loadConsultationNote,
  requireConsultationAccess,
  getConsultationNote,
);
consultationsRouter.patch(
  '/:id',
  requireRole('operator', 'admin'),
  loadConsultationNote,
  requireConsultationAccess,
  validate({ body: consultationUpdateSchema }),
  updateConsultationNote,
);
consultationsRouter.delete(
  '/:id',
  requireRole('operator', 'admin'),
  loadConsultationNote,
  requireConsultationAccess,
  deleteConsultationNote,
);

const prescriptionsRouter = express.Router();

prescriptionsRouter.use(requireAuth);
prescriptionsRouter.get('/', listPrescriptions);
prescriptionsRouter.post(
  '/',
  requireRole('operator'),
  validate({ body: prescriptionCreateSchema }),
  createPrescription,
);
prescriptionsRouter.get(
  '/:id',
  loadPrescription,
  requirePrescriptionAccess,
  getPrescription,
);
prescriptionsRouter.patch(
  '/:id',
  requireRole('operator', 'admin'),
  loadPrescription,
  requirePrescriptionAccess,
  validate({ body: prescriptionUpdateSchema }),
  updatePrescription,
);
prescriptionsRouter.delete(
  '/:id',
  requireRole('operator', 'admin'),
  loadPrescription,
  requirePrescriptionAccess,
  deletePrescription,
);

const patientHistoryRouter = express.Router();

patientHistoryRouter.use(requireAuth);
patientHistoryRouter.get('/:patientId/history', getPatientHistory);

async function getOperatorAnalytics(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctor = await getSessionDoctorProfile(req);
    const doctorId = new mongoose.Types.ObjectId(String(doctor._id));

    const [revenueStats, monthlyAppointmentVolume, ratingsByDoctor] =
      await Promise.all([
        PaymentModel.aggregate([
          {
            $match: {
              status: 'paid',
            },
          },
          {
            $lookup: {
              from: 'appointments',
              localField: 'appointment',
              foreignField: '_id',
              as: 'appointmentData',
            },
          },
          {
            $unwind: '$appointmentData',
          },
          {
            $match: {
              'appointmentData.doctor': doctorId,
            },
          },
          {
            $group: {
              _id: null,
              totalRevenue: { $sum: '$amount' },
              paidTransactions: { $sum: 1 },
            },
          },
          {
            $project: {
              _id: 0,
              totalRevenue: { $round: ['$totalRevenue', 2] },
              paidTransactions: 1,
            },
          },
        ]),
        AppointmentModel.aggregate([
          {
            $match: {
              doctor: doctorId,
            },
          },
          {
            $lookup: {
              from: 'appointment_slots',
              localField: 'slot',
              foreignField: '_id',
              as: 'slotInfo',
            },
          },
          {
            $unwind: {
              path: '$slotInfo',
              preserveNullAndEmptyArrays: true,
            },
          },
          {
            $addFields: {
              effectiveDate: {
                $ifNull: ['$slotInfo.date', '$createdAt'],
              },
            },
          },
          {
            $group: {
              _id: {
                year: { $year: '$effectiveDate' },
                month: { $month: '$effectiveDate' },
              },
              totalAppointments: { $sum: 1 },
              pending: {
                $sum: {
                  $cond: [{ $eq: ['$status', 'pending'] }, 1, 0],
                },
              },
              confirmed: {
                $sum: {
                  $cond: [{ $eq: ['$status', 'confirmed'] }, 1, 0],
                },
              },
              inProgress: {
                $sum: {
                  $cond: [{ $eq: ['$status', 'in_progress'] }, 1, 0],
                },
              },
              completed: {
                $sum: {
                  $cond: [{ $eq: ['$status', 'completed'] }, 1, 0],
                },
              },
              cancelled: {
                $sum: {
                  $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0],
                },
              },
            },
          },
          {
            $project: {
              _id: 0,
              year: '$_id.year',
              month: '$_id.month',
              monthKey: {
                $concat: [
                  { $toString: '$_id.year' },
                  '-',
                  {
                    $cond: [
                      { $lt: ['$_id.month', 10] },
                      { $concat: ['0', { $toString: '$_id.month' }] },
                      { $toString: '$_id.month' },
                    ],
                  },
                ],
              },
              totalAppointments: 1,
              total: '$totalAppointments',
              pending: 1,
              confirmed: 1,
              inProgress: 1,
              completed: 1,
              cancelled: 1,
            },
          },
          {
            $sort: {
              year: 1,
              month: 1,
            },
          },
        ]),
        AppointmentModel.aggregate([
          {
            $match: {
              doctor: doctorId,
              $or: [
                { rating: { $gte: 1, $lte: 5 } },
                { patientRating: { $gte: 1, $lte: 5 } },
              ],
            },
          },
          {
            $addFields: {
              ratingValue: {
                $ifNull: ['$rating', '$patientRating'],
              },
            },
          },
          {
            $group: {
              _id: '$doctor',
              averageRating: { $avg: '$ratingValue' },
              ratingCount: { $sum: 1 },
            },
          },
          {
            $project: {
              _id: 0,
              doctorId: { $toString: '$_id' },
              averageRating: { $round: ['$averageRating', 2] },
              ratingCount: 1,
            },
          },
        ]),
      ]);

    const revenue = revenueStats[0] ?? {
      totalRevenue: 0,
      paidTransactions: 0,
    };
    const totalAppointments = monthlyAppointmentVolume.reduce(
      (total, month) => total + Number(month.totalAppointments ?? 0),
      0,
    );
    const averageRating =
      ratingsByDoctor.length > 0
        ? ratingsByDoctor[0].averageRating
        : 0;

    const analytics = {
      doctorId: String(doctorId),
      totalRevenue: revenue.totalRevenue,
      paidTransactions: revenue.paidTransactions,
      totalAppointments,
      monthlyAppointmentVolume,
      ratingsByDoctor,
      averageRating,
    };

    res.status(200).json({
      success: true,
      doctor: {
        id: String(doctorId),
        name: req.user?.name ?? null,
        specialization: doctor.specialization ?? null,
        location: doctor.location ?? null,
        consultationFee: doctor.consultationFee ?? null,
      },
      ...analytics,
      monthlyAppointments: monthlyAppointmentVolume,
      analytics,
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
}

const analyticsRouter = express.Router();

analyticsRouter.use(requireAuth);
analyticsRouter.get(
  '/operator',
  requireRole('operator'),
  getOperatorAnalytics,
);

const specialtyCreateSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    department: objectIdSchema.nullable().optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const specialtyUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    department: objectIdSchema.nullable().optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one specialty field is required',
  });

const adminUserRoleSchema = z
  .object({
    role: z.enum(['patient', 'operator', 'admin']),
  })
  .strict();

const adminUserStatusSchema = z
  .object({
    isActive: z.boolean().optional(),
    status: z.enum(['active', 'suspended']).optional(),
  })
  .strict()
  .refine(
    (data) => data.isActive !== undefined || data.status !== undefined,
    { message: 'isActive or status is required' },
  );

const adminUserUpdateSchema = z
  .object({
    role: z.enum(['patient', 'operator', 'admin']).optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one user field is required',
  });

const doctorApplicationActionSchema = z
  .object({
    verificationNote: z.string().trim().max(1000).nullable().optional(),
    rejectionReason: z.string().trim().max(1000).nullable().optional(),
    reason: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

function isUserRoleValue(value: unknown): value is UserRole {
  return value === 'patient' || value === 'operator' || value === 'admin';
}

function serializeSpecialty(specialty: Record<string, unknown>) {
  const populatedDepartment = isPopulatedRecord(specialty.department)
    ? specialty.department
    : null;
  return {
    id: String(specialty._id),
    name: specialty.name ?? null,
    description: specialty.description ?? null,
    department: populatedDepartment
      ? {
          id: String(populatedDepartment._id),
          name: populatedDepartment.name ?? null,
        }
      : null,
    departmentId: populatedDepartment
      ? String(populatedDepartment._id)
      : specialty.department
        ? String(specialty.department)
        : null,
    isActive: specialty.isActive ?? true,
    createdAt: specialty.createdAt ?? null,
    updatedAt: specialty.updatedAt ?? null,
  };
}

async function resolveSpecialtyDepartment(
  value: unknown,
): Promise<mongoose.Types.ObjectId | null | undefined> {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) {
    throw httpError(400, 'Invalid department id');
  }

  const exists = await DepartmentModel.exists({ _id: value });
  if (!exists) {
    throw httpError(400, 'Department not found');
  }
  return new mongoose.Types.ObjectId(value);
}

async function findPopulatedSpecialtyById(id: string) {
  return SpecialtyModel.findById(id).populate('department', 'name').lean();
}

async function listPublicSpecialties(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const filter: mongoose.QueryFilter<Specialty> = { isActive: true };
    const department = getQueryString(
      req.query.department ?? req.query.departmentId,
    );
    if (department !== undefined) {
      if (!mongoose.isValidObjectId(department)) {
        next(httpError(400, 'Invalid department id'));
        return;
      }
      filter.department = new mongoose.Types.ObjectId(department);
    }

    const specialties = await SpecialtyModel.find(filter)
      .populate('department', 'name')
      .sort({ name: 1 })
      .limit(200)
      .lean();

    res.status(200).json({
      success: true,
      count: specialties.length,
      specialties: specialties.map((specialty) =>
        serializeSpecialty(
          specialty as unknown as Record<string, unknown>,
        ),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function listAllSpecialtiesAdmin(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const specialties = await SpecialtyModel.find({})
      .populate('department', 'name')
      .sort({ name: 1 })
      .limit(500)
      .lean();

    res.status(200).json({
      success: true,
      count: specialties.length,
      specialties: specialties.map((specialty) =>
        serializeSpecialty(
          specialty as unknown as Record<string, unknown>,
        ),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function getSpecialty(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid specialty id'));
      return;
    }

    const specialty = await SpecialtyModel.findOne({
      _id: id,
      isActive: true,
    })
      .populate('department', 'name')
      .lean();
    if (!specialty) {
      next(httpError(404, 'Specialty not found'));
      return;
    }

    res.status(200).json({
      success: true,
      specialty: serializeSpecialty(
        specialty as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function createSpecialty(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = String(body.name);

    const existing = await SpecialtyModel.exists({ name });
    if (existing) {
      next(httpError(409, 'Specialty name already exists'));
      return;
    }

    const department = await resolveSpecialtyDepartment(body.department);
    const payload: Record<string, unknown> = { name };
    if (department !== undefined) {
      payload.department = department;
    }
    if (body.description !== undefined) {
      payload.description = body.description;
    }
    if (body.isActive !== undefined) {
      payload.isActive = body.isActive;
    }

    const created = await SpecialtyModel.create(
      payload as unknown as Partial<Specialty>,
    );
    const specialty = await findPopulatedSpecialtyById(String(created._id));

    res.status(201).json({
      success: true,
      message: 'Specialty created successfully',
      specialty: serializeSpecialty(
        specialty as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      next(httpError(409, 'Specialty name already exists'));
      return;
    }
    next(error);
  }
}

async function updateSpecialty(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid specialty id'));
      return;
    }

    const existing = await SpecialtyModel.findById(id).lean();
    if (!existing) {
      next(httpError(404, 'Specialty not found'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};

    if (body.name !== undefined) {
      if (body.name !== existing.name) {
        const duplicate = await SpecialtyModel.exists({
          name: body.name,
          _id: { $ne: id },
        });
        if (duplicate) {
          next(httpError(409, 'Specialty name already exists'));
          return;
        }
      }
      updates.name = body.name;
    }
    if (body.department !== undefined) {
      updates.department = await resolveSpecialtyDepartment(body.department);
    }
    if (body.description !== undefined) {
      updates.description = body.description;
    }
    if (body.isActive !== undefined) {
      updates.isActive = body.isActive;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid specialty fields to update'));
      return;
    }

    const specialty = await SpecialtyModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    )
      .populate('department', 'name')
      .lean();

    if (!specialty) {
      next(httpError(404, 'Specialty not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Specialty updated successfully',
      specialty: serializeSpecialty(
        specialty as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      next(httpError(409, 'Specialty name already exists'));
      return;
    }
    next(error);
  }
}

async function deleteSpecialty(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid specialty id'));
      return;
    }

    const specialty = await SpecialtyModel.findByIdAndDelete(id)
      .populate('department', 'name')
      .lean();
    if (!specialty) {
      next(httpError(404, 'Specialty not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Specialty deleted successfully',
      specialty: serializeSpecialty(
        specialty as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function listDoctorApplications(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const filter: mongoose.QueryFilter<Doctor> = {};
    const status = getQueryString(
      req.query.status ?? req.query.verificationStatus,
    )?.toLowerCase();
    if (status !== undefined && status !== 'all') {
      if (status === 'pending' || status === 'verified' || status === 'rejected') {
        filter.verificationStatus = status;
      } else {
        next(httpError(400, 'Invalid application status filter'));
        return;
      }
    }

    const department = getQueryString(
      req.query.department ?? req.query.departmentId,
    );
    if (department !== undefined) {
      if (!mongoose.isValidObjectId(department)) {
        next(httpError(400, 'Invalid department id'));
        return;
      }
      filter.department = new mongoose.Types.ObjectId(department);
    }

    const limit = parseLimitQuery(req.query.limit, 100);
    const applications = await DoctorModel.find(filter)
      .populate('user', 'name email phone image')
      .populate('department', 'name description')
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const serialized = applications.map((application) =>
      serializeDoctor(application as unknown as Record<string, unknown>),
    );

    res.status(200).json({
      success: true,
      count: serialized.length,
      applications: serialized,
      doctors: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function getDoctorApplication(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctorId = getDoctorIdParam(req);
    if (!doctorId) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    const doctor = await DoctorModel.findById(doctorId)
      .populate('user', 'name email phone image')
      .populate('department', 'name description')
      .lean();
    if (!doctor) {
      next(httpError(404, 'Doctor application not found'));
      return;
    }

    const serialized = serializeDoctor(
      doctor as unknown as Record<string, unknown>,
    );
    res.status(200).json({
      success: true,
      application: serialized,
      doctor: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function approveDoctorApplication(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctorId = getDoctorIdParam(req);
    if (!doctorId) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    const existing = await DoctorModel.findById(doctorId).lean();
    if (!existing) {
      next(httpError(404, 'Doctor application not found'));
      return;
    }

    const parsed = doctorApplicationActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      next(httpError(400, formatZodError(parsed.error)));
      return;
    }

    const note =
      parsed.data.verificationNote ??
      parsed.data.rejectionReason ??
      parsed.data.reason;
    const updates: Record<string, unknown> = {
      verificationStatus: 'verified',
    };
    if (note !== undefined) {
      updates.verificationNote = note;
    }

    const doctor = await DoctorModel.findByIdAndUpdate(
      doctorId,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    )
      .populate('user', 'name email phone image')
      .populate('department', 'name description')
      .lean();

    const serialized = serializeDoctor(
      doctor as unknown as Record<string, unknown>,
    );
    res.status(200).json({
      success: true,
      message: 'Doctor application approved successfully',
      doctor: serialized,
      application: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function rejectDoctorApplication(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctorId = getDoctorIdParam(req);
    if (!doctorId) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    const existing = await DoctorModel.findById(doctorId).lean();
    if (!existing) {
      next(httpError(404, 'Doctor application not found'));
      return;
    }

    const parsed = doctorApplicationActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      next(httpError(400, formatZodError(parsed.error)));
      return;
    }

    const note =
      parsed.data.verificationNote ??
      parsed.data.rejectionReason ??
      parsed.data.reason;
    const updates: Record<string, unknown> = {
      verificationStatus: 'rejected',
      isFeatured: false,
    };
    if (note !== undefined) {
      updates.verificationNote = note;
    }

    const doctor = await DoctorModel.findByIdAndUpdate(
      doctorId,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    )
      .populate('user', 'name email phone image')
      .populate('department', 'name description')
      .lean();

    const serialized = serializeDoctor(
      doctor as unknown as Record<string, unknown>,
    );
    res.status(200).json({
      success: true,
      message: 'Doctor application rejected',
      doctor: serialized,
      application: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function toggleDoctorVerification(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const doctorId = getDoctorIdParam(req);
    if (!doctorId) {
      next(httpError(400, 'Invalid doctor id'));
      return;
    }

    const existing = await DoctorModel.findById(doctorId).lean();
    if (!existing) {
      next(httpError(404, 'Doctor profile not found'));
      return;
    }

    const nextStatus =
      existing.verificationStatus === 'verified' ? 'pending' : 'verified';
    const updates: Record<string, unknown> = {
      verificationStatus: nextStatus,
    };
    if (nextStatus !== 'verified') {
      updates.isFeatured = false;
    }

    const doctor = await DoctorModel.findByIdAndUpdate(
      doctorId,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    )
      .populate('user', 'name email phone image')
      .populate('department', 'name description')
      .lean();

    res.status(200).json({
      success: true,
      message: `Doctor verification status set to ${nextStatus}`,
      doctor: serializeDoctor(doctor as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function listAdminUsers(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const filter: mongoose.QueryFilter<User> = {};

    const role = getQueryString(req.query.role);
    if (role !== undefined) {
      if (!isUserRoleValue(role)) {
        next(httpError(400, 'Invalid role filter'));
        return;
      }
      filter.role = role;
    }

    const active = parseBooleanQuery(
      req.query.isActive ?? req.query.active,
      'isActive',
    );
    if (active !== undefined) {
      filter.isActive = active;
    }

    const status = getQueryString(req.query.status)?.toLowerCase();
    if (status !== undefined && status !== 'all') {
      if (status === 'active') {
        filter.isActive = true;
      } else if (status === 'suspended' || status === 'inactive') {
        filter.isActive = false;
      } else {
        next(httpError(400, 'Invalid user status filter'));
        return;
      }
    }

    const search = getQueryString(req.query.search ?? req.query.q);
    if (search) {
      const pattern = { $regex: escapeRegExp(search), $options: 'i' };
      filter.$or = [{ name: pattern }, { email: pattern }, { phone: pattern }];
    }

    const users = await UserModel.find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    res.status(200).json({
      success: true,
      count: users.length,
      users: users.map((user) =>
        serializeProfile(user as unknown as Record<string, unknown>),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function getAdminUser(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.params.userId;
    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      next(httpError(400, 'Invalid user id'));
      return;
    }

    const user = await UserModel.findById(userId).select('-__v').lean();
    if (!user) {
      next(httpError(404, 'User not found'));
      return;
    }

    res.status(200).json({
      success: true,
      user: serializeProfile(user as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function setAdminUserActive(
  req: Request,
  res: Response,
  next: NextFunction,
  isActive: boolean,
  message: string,
): Promise<void> {
  try {
    const userId = req.params.userId;
    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      next(httpError(400, 'Invalid user id'));
      return;
    }

    if (!isActive && req.user?.id === userId) {
      next(httpError(400, 'You cannot suspend your own account'));
      return;
    }

    const user = await UserModel.findByIdAndUpdate(
      userId,
      { $set: { isActive } },
      { returnDocument: 'after', runValidators: true },
    )
      .select('-__v')
      .lean();

    if (!user) {
      next(httpError(404, 'User not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message,
      user: serializeProfile(user as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function updateAdminUserRole(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.params.userId;
    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      next(httpError(400, 'Invalid user id'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const user = await UserModel.findByIdAndUpdate(
      userId,
      { $set: { role: body.role } },
      { returnDocument: 'after', runValidators: true },
    )
      .select('-__v')
      .lean();

    if (!user) {
      next(httpError(404, 'User not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'User role updated successfully',
      user: serializeProfile(user as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function updateAdminUser(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.params.userId;
    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      next(httpError(400, 'Invalid user id'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.isActive === false && req.user?.id === userId) {
      next(httpError(400, 'You cannot suspend your own account'));
      return;
    }

    const updates: Record<string, unknown> = {};
    if (body.role !== undefined) updates.role = body.role;
    if (body.isActive !== undefined) updates.isActive = body.isActive;

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid user fields to update'));
      return;
    }

    const user = await UserModel.findByIdAndUpdate(
      userId,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    )
      .select('-__v')
      .lean();

    if (!user) {
      next(httpError(404, 'User not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'User updated successfully',
      user: serializeProfile(user as unknown as Record<string, unknown>),
    });
  } catch (error) {
    next(error);
  }
}

async function updateAdminUserStatus(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const isActive =
      typeof body.isActive === 'boolean'
        ? body.isActive
        : body.status === 'active';
    await setAdminUserActive(
      req,
      res,
      next,
      isActive,
      isActive
        ? 'User reactivated successfully'
        : 'User suspended successfully',
    );
  } catch (error) {
    next(error);
  }
}

const PAYMENT_STATUS_OPTIONS = [
  'pending',
  'paid',
  'failed',
  'refunded',
  'cancelled',
] as const;
const PAYMENT_METHOD_OPTIONS = [
  'card',
  'cash',
  'bank_transfer',
  'mobile_wallet',
  'other',
] as const;

function isPaymentStatusOption(
  value: unknown,
): value is (typeof PAYMENT_STATUS_OPTIONS)[number] {
  return (
    typeof value === 'string' &&
    (PAYMENT_STATUS_OPTIONS as readonly string[]).includes(value)
  );
}

function isPaymentMethodOption(
  value: unknown,
): value is (typeof PAYMENT_METHOD_OPTIONS)[number] {
  return (
    typeof value === 'string' &&
    (PAYMENT_METHOD_OPTIONS as readonly string[]).includes(value)
  );
}

function parseAuditDateQuery(value: unknown, name: string): Date | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw httpError(400, `Invalid ${name}`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw httpError(400, `Invalid ${name}`);
  }
  return parsed;
}

async function getTransactionAudit(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const match: Record<string, unknown> = {};

    const status = getQueryString(req.query.status)?.toLowerCase();
    if (status !== undefined) {
      if (!isPaymentStatusOption(status)) {
        next(httpError(400, 'Invalid payment status filter'));
        return;
      }
      match.status = status;
    }

    const method = getQueryString(req.query.method)?.toLowerCase();
    if (method !== undefined) {
      if (!isPaymentMethodOption(method)) {
        next(httpError(400, 'Invalid payment method filter'));
        return;
      }
      match.method = method;
    }

    const patientId = getQueryString(
      req.query.patient ?? req.query.patientId,
    );
    if (patientId !== undefined) {
      if (!mongoose.isValidObjectId(patientId)) {
        next(httpError(400, 'Invalid patient id'));
        return;
      }
      match.patient = new mongoose.Types.ObjectId(patientId);
    }

    const appointmentId = getQueryString(
      req.query.appointment ?? req.query.appointmentId,
    );
    if (appointmentId !== undefined) {
      if (!mongoose.isValidObjectId(appointmentId)) {
        next(httpError(400, 'Invalid appointment id'));
        return;
      }
      match.appointment = new mongoose.Types.ObjectId(appointmentId);
    }

    const transactionId = getQueryString(req.query.transactionId);
    if (transactionId !== undefined) {
      match.transactionId = transactionId;
    }

    const from = parseAuditDateQuery(
      req.query.from ?? req.query.startDate,
      'from date',
    );
    const to = parseAuditDateQuery(
      req.query.to ?? req.query.endDate,
      'to date',
    );
    if (from && to && from.getTime() > to.getTime()) {
      next(httpError(400, 'from date cannot be after to date'));
      return;
    }
    if (from || to) {
      match.createdAt = {
        ...(from ? { $gte: from } : {}),
        ...(to ? { $lte: to } : {}),
      };
    }

    const limit = parseLimitQuery(req.query.limit, 100, 500);

    const transactions = await PaymentModel.aggregate([
      { $match: match },
      { $sort: { createdAt: -1 } },
      { $limit: limit },
      {
        $lookup: {
          from: 'appointments',
          localField: 'appointment',
          foreignField: '_id',
          as: 'appointmentData',
        },
      },
      {
        $unwind: {
          path: '$appointmentData',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'patient',
          foreignField: '_id',
          as: 'patientData',
        },
      },
      {
        $unwind: {
          path: '$patientData',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: 'doctors',
          localField: 'appointmentData.doctor',
          foreignField: '_id',
          as: 'doctorData',
        },
      },
      {
        $unwind: {
          path: '$doctorData',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $project: {
          _id: 0,
          id: { $toString: '$_id' },
          appointmentId: {
            $cond: [
              { $ifNull: ['$appointmentData._id', false] },
              { $toString: '$appointmentData._id' },
              {
                $cond: [
                  { $ifNull: ['$appointment', false] },
                  { $toString: '$appointment' },
                  null,
                ],
              },
            ],
          },
          patientId: { $toString: '$patient' },
          doctorId: {
            $cond: [
              { $ifNull: ['$doctorData._id', false] },
              { $toString: '$doctorData._id' },
              null,
            ],
          },
          amount: 1,
          currency: 1,
          method: 1,
          status: 1,
          transactionId: { $ifNull: ['$transactionId', null] },
          paidAt: { $ifNull: ['$paidAt', null] },
          createdAt: 1,
          updatedAt: 1,
          appointmentStatus: {
            $ifNull: ['$appointmentData.status', null],
          },
          patient: {
            $cond: [
              { $ifNull: ['$patientData._id', false] },
              {
                id: { $toString: '$patientData._id' },
                name: { $ifNull: ['$patientData.name', null] },
                email: { $ifNull: ['$patientData.email', null] },
              },
              null,
            ],
          },
          doctor: {
            $cond: [
              { $ifNull: ['$doctorData._id', false] },
              {
                id: { $toString: '$doctorData._id' },
                specialization: {
                  $ifNull: ['$doctorData.specialization', null],
                },
                location: { $ifNull: ['$doctorData.location', null] },
              },
              null,
            ],
          },
        },
      },
    ]);

    res.status(200).json({
      success: true,
      count: transactions.length,
      transactions,
      payments: transactions,
    });
  } catch (error) {
    next(error);
  }
}

async function getGlobalAnalytics(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const [
      revenueStats,
      userStats,
      appointmentStats,
      doctorSpecialtyStats,
      appointmentSpecialtyStats,
    ] = await Promise.all([
      PaymentModel.aggregate([
        { $match: { status: 'paid' } },
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: '$amount' },
            paidTransactions: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            totalRevenue: { $round: ['$totalRevenue', 2] },
            paidTransactions: 1,
          },
        },
      ]),
      UserModel.aggregate([
        {
          $group: {
            _id: null,
            totalUsers: { $sum: 1 },
            activeUsers: {
              $sum: {
                $cond: [{ $ne: ['$isActive', false] }, 1, 0],
              },
            },
            suspendedUsers: {
              $sum: {
                $cond: [{ $eq: ['$isActive', false] }, 1, 0],
              },
            },
            patientCount: {
              $sum: {
                $cond: [{ $eq: ['$role', 'patient'] }, 1, 0],
              },
            },
            operatorCount: {
              $sum: {
                $cond: [{ $eq: ['$role', 'operator'] }, 1, 0],
              },
            },
            adminCount: {
              $sum: {
                $cond: [{ $eq: ['$role', 'admin'] }, 1, 0],
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            totalUsers: 1,
            activeUsers: 1,
            suspendedUsers: 1,
            byRole: {
              patient: '$patientCount',
              operator: '$operatorCount',
              admin: '$adminCount',
            },
          },
        },
      ]),
      AppointmentModel.aggregate([
        {
          $group: {
            _id: null,
            totalAppointments: { $sum: 1 },
            activeAppointments: {
              $sum: {
                $cond: [
                  {
                    $in: [
                      '$status',
                      ['pending', 'confirmed', 'in_progress'],
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            completedAppointments: {
              $sum: {
                $cond: [{ $eq: ['$status', 'completed'] }, 1, 0],
              },
            },
            cancelledAppointments: {
              $sum: {
                $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0],
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            totalAppointments: 1,
            activeAppointments: 1,
            completedAppointments: 1,
            cancelledAppointments: 1,
          },
        },
      ]),
      DoctorModel.aggregate([
        {
          $match: {
            specialization: { $exists: true, $nin: [null, ''] },
          },
        },
        {
          $group: {
            _id: { $trim: { input: '$specialization' } },
            doctorCount: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            specialty: '$_id',
            doctorCount: 1,
          },
        },
      ]),
      AppointmentModel.aggregate([
        {
          $lookup: {
            from: 'doctors',
            localField: 'doctor',
            foreignField: '_id',
            as: 'doctorInfo',
          },
        },
        { $unwind: '$doctorInfo' },
        {
          $match: {
            'doctorInfo.specialization': {
              $exists: true,
              $nin: [null, ''],
            },
          },
        },
        {
          $group: {
            _id: { $trim: { input: '$doctorInfo.specialization' } },
            appointmentCount: { $sum: 1 },
          },
        },
        {
          $project: {
            _id: 0,
            specialty: '$_id',
            appointmentCount: 1,
          },
        },
        { $sort: { appointmentCount: -1 } },
      ]),
    ]);

    const revenue = revenueStats[0] ?? {
      totalRevenue: 0,
      paidTransactions: 0,
    };
    const users = userStats[0] ?? {
      totalUsers: 0,
      activeUsers: 0,
      suspendedUsers: 0,
      byRole: { patient: 0, operator: 0, admin: 0 },
    };
    const appointments = appointmentStats[0] ?? {
      totalAppointments: 0,
      activeAppointments: 0,
      completedAppointments: 0,
      cancelledAppointments: 0,
    };

    const specialtyMap = new Map<
      string,
      { specialty: string; doctorCount: number; appointmentCount: number }
    >();

    for (const item of doctorSpecialtyStats) {
      const specialty = String(item.specialty ?? '').trim();
      if (!specialty) continue;
      specialtyMap.set(specialty, {
        specialty,
        doctorCount: Number(item.doctorCount ?? 0),
        appointmentCount: 0,
      });
    }

    for (const item of appointmentSpecialtyStats) {
      const specialty = String(item.specialty ?? '').trim();
      if (!specialty) continue;
      const existing = specialtyMap.get(specialty) ?? {
        specialty,
        doctorCount: 0,
        appointmentCount: 0,
      };
      existing.appointmentCount = Number(item.appointmentCount ?? 0);
      specialtyMap.set(specialty, existing);
    }

    const topSpecialties = [...specialtyMap.values()]
      .sort(
        (a, b) =>
          b.appointmentCount - a.appointmentCount ||
          b.doctorCount - a.doctorCount ||
          a.specialty.localeCompare(b.specialty),
      )
      .slice(0, 10);

    const analytics = {
      totalRevenue: revenue.totalRevenue,
      paidTransactions: revenue.paidTransactions,
      users,
      totalUsers: users.totalUsers,
      activeUsers: users.activeUsers,
      suspendedUsers: users.suspendedUsers,
      activeAppointments: appointments.activeAppointments,
      totalAppointments: appointments.totalAppointments,
      completedAppointments: appointments.completedAppointments,
      cancelledAppointments: appointments.cancelledAppointments,
      topSpecialties,
    };

    res.status(200).json({
      success: true,
      analytics,
      ...analytics,
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
}

const specialtiesRouter = express.Router();

specialtiesRouter.get('/', listPublicSpecialties);
specialtiesRouter.post(
  '/',
  requireAuth,
  requireRole('admin'),
  validate({ body: specialtyCreateSchema }),
  createSpecialty,
);
specialtiesRouter.get('/:id', getSpecialty);
specialtiesRouter.patch(
  '/:id',
  requireAuth,
  requireRole('admin'),
  validate({ body: specialtyUpdateSchema }),
  updateSpecialty,
);
specialtiesRouter.delete(
  '/:id',
  requireAuth,
  requireRole('admin'),
  deleteSpecialty,
);

const paymentCheckoutSchema = z
  .object({
    appointmentId: objectIdSchema.optional(),
    appointment: objectIdSchema.optional(),
  })
  .refine((data) => Boolean(data.appointmentId ?? data.appointment), {
    message: 'appointmentId is required',
  });

let stripeClient: Stripe | undefined;

function getStripe(): Stripe {
  if (!env.STRIPE_SECRET_KEY) {
    throw httpError(503, 'Stripe payment service is not configured');
  }

  if (!stripeClient) {
    const config: {
      host?: string;
      port?: number;
      protocol?: 'http' | 'https';
    } = {};

    if (env.STRIPE_API_HOST) {
      config.host = env.STRIPE_API_HOST;
    }
    if (env.STRIPE_API_PORT) {
      config.port = env.STRIPE_API_PORT;
    }
    if (
      env.STRIPE_API_PROTOCOL === 'http' ||
      env.STRIPE_API_PROTOCOL === 'https'
    ) {
      config.protocol = env.STRIPE_API_PROTOCOL;
    }

    stripeClient = new Stripe(
      env.STRIPE_SECRET_KEY,
      Object.keys(config).length > 0 ? config : undefined,
    );
  }

  return stripeClient;
}

function getFrontendBaseUrl(): string {
  const origin =
    env.CORS_ORIGIN === '*'
      ? 'http://localhost:3000'
      : env.CORS_ORIGIN.split(',')[0]?.trim() || 'http://localhost:3000';
  return origin.replace(/\/+$/, '');
}

function isPaymentRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof mongoose.Types.ObjectId) &&
    !('_bsontype' in value)
  );
}

function serializePayment(payment: Record<string, unknown>) {
  const appointment = isPaymentRecord(payment.appointment)
    ? payment.appointment
    : null;
  const patient = isPaymentRecord(payment.patient)
    ? payment.patient
    : null;
  const slot =
    appointment && isPaymentRecord(appointment.slot)
      ? appointment.slot
      : null;
  const department =
    appointment && isPaymentRecord(appointment.department)
      ? appointment.department
      : null;
  const doctor =
    appointment && isPaymentRecord(appointment.doctor)
      ? appointment.doctor
      : null;
  const doctorUser =
    doctor && isPaymentRecord(doctor.user) ? doctor.user : null;

  const appointmentId = appointment
    ? String(appointment._id)
    : payment.appointment
      ? String(payment.appointment)
      : null;
  const patientId = patient
    ? String(patient._id)
    : payment.patient
      ? String(payment.patient)
      : null;
  const doctorId = doctor
    ? String(doctor._id)
    : appointment?.doctor
      ? String(appointment.doctor)
      : null;
  const status = String(payment.status ?? 'pending');
  const transactionReference =
    payment.transactionId ??
    payment.stripePaymentIntentId ??
    payment.stripeSessionId ??
    null;
  const paymentTimestamp = payment.paidAt ?? payment.createdAt ?? null;

  const appointmentDetails = appointment
    ? {
        id: appointmentId,
        status: appointment.status ?? null,
        date: slot?.date ?? null,
        startTime: slot?.startTime ?? null,
        endTime: slot?.endTime ?? null,
        consultationMode:
          appointment.consultationMode ??
          slot?.consultationMode ??
          null,
        consultationFee: appointment.consultationFee ?? null,
        reason: appointment.reason ?? null,
        doctor: doctor
          ? {
              id: doctorId,
              name: doctorUser?.name ?? null,
              specialization: doctor.specialization ?? null,
              location: doctor.location ?? null,
            }
          : null,
        department: department
          ? {
              id: String(department._id),
              name: department.name ?? null,
            }
          : null,
      }
    : null;

  const patientDetails = patient
    ? {
        id: patientId,
        name: patient.name ?? null,
        email: patient.email ?? null,
        phone: patient.phone ?? null,
      }
    : null;

  return {
    id: String(payment._id),
    appointment: appointmentId,
    appointmentId,
    patient: patientId,
    patientId,
    doctorId:
      doctorId ??
      (appointmentDetails?.doctor as Record<string, unknown> | null)?.id ??
      null,
    bookingReference: payment.bookingReference ?? appointmentId,
    amount: payment.amount ?? 0,
    currency: payment.currency ?? 'USD',
    method: payment.method ?? null,
    status,
    transactionReference,
    transactionId: payment.transactionId ?? null,
    sessionId: payment.stripeSessionId ?? null,
    stripeSessionId: payment.stripeSessionId ?? null,
    stripePaymentIntentId: payment.stripePaymentIntentId ?? null,
    checkoutUrl: payment.stripeCheckoutUrl ?? null,
    paidAt: payment.paidAt ?? null,
    failedAt: payment.failedAt ?? null,
    cancelledAt: payment.cancelledAt ?? null,
    paymentTimestamp,
    createdAt: payment.createdAt ?? null,
    updatedAt: payment.updatedAt ?? null,
    appointmentDetails,
    appointmentDate: slot?.date ?? null,
    startTime: slot?.startTime ?? null,
    endTime: slot?.endTime ?? null,
    consultationMode:
      appointment?.consultationMode ?? slot?.consultationMode ?? null,
    appointmentStatus: appointment?.status ?? null,
    patientDetails,
    receiptAvailable: status === 'paid',
  };
}

async function createCheckoutSession(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const appointmentIdRaw = body.appointmentId ?? body.appointment;

    if (
      typeof appointmentIdRaw !== 'string' ||
      !mongoose.isValidObjectId(appointmentIdRaw)
    ) {
      next(httpError(400, 'Invalid appointment id'));
      return;
    }

    const appointment = await AppointmentModel.findById(
      appointmentIdRaw,
    ).lean();
    if (!appointment) {
      next(httpError(404, 'Appointment not found'));
      return;
    }

    if (String(appointment.patient) !== req.user!.id) {
      next(
        httpError(403, 'You can only pay for your own appointments'),
      );
      return;
    }

    const appointmentStatus = String(appointment.status ?? '');
    if (appointmentStatus === 'cancelled') {
      next(httpError(409, 'Cancelled appointments cannot be paid'));
      return;
    }
    if (!['pending', 'confirmed'].includes(appointmentStatus)) {
      next(
        httpError(
          409,
          `Appointment with status '${appointmentStatus}' is not eligible for payment`,
        ),
      );
      return;
    }

    if (
      typeof appointment.consultationFee !== 'number' ||
      appointment.consultationFee <= 0
    ) {
      next(
        httpError(400, 'Appointment does not have a valid payable amount'),
      );
      return;
    }

    const amount = appointment.consultationFee;
    const currency = env.STRIPE_CURRENCY;
    const currencyUpper = currency.toUpperCase();
    const bookingReference = String(appointment._id);

    const existingPayment = await PaymentModel.findOne({
      appointment: appointment._id,
    }).lean();

    if (existingPayment?.status === 'paid') {
      next(httpError(409, 'Appointment has already been paid'));
      return;
    }
    if (existingPayment?.status === 'refunded') {
      next(httpError(409, 'Appointment payment has already been refunded'));
      return;
    }
    if (
      existingPayment?.status === 'pending' &&
      typeof existingPayment.stripeCheckoutUrl === 'string' &&
      existingPayment.stripeCheckoutUrl.length > 0
    ) {
      res.status(200).json({
        success: true,
        message: 'Checkout session already exists',
        checkoutUrl: existingPayment.stripeCheckoutUrl,
        url: existingPayment.stripeCheckoutUrl,
        sessionId: existingPayment.stripeSessionId ?? null,
        bookingReference: existingPayment.bookingReference ?? bookingReference,
        payment: serializePayment(
          existingPayment as unknown as Record<string, unknown>,
        ),
      });
      return;
    }
    if (existingPayment?.status === 'pending') {
      next(
        httpError(
          409,
          'Payment for this appointment is already being processed',
        ),
      );
      return;
    }

    let payment: Record<string, unknown> | null = null;

    if (existingPayment) {
      const updated = await PaymentModel.findOneAndUpdate(
        {
          _id: existingPayment._id,
          status: { $in: ['failed', 'cancelled'] },
        },
        {
          $set: {
            status: 'pending',
            patient: new mongoose.Types.ObjectId(req.user!.id),
            amount,
            currency: currencyUpper,
            method: 'card',
            bookingReference,
          },
          $unset: {
            stripeSessionId: 1,
            stripePaymentIntentId: 1,
            stripeCheckoutUrl: 1,
            transactionId: 1,
            paidAt: 1,
            failedAt: 1,
            cancelledAt: 1,
            lastStripeEventId: 1,
          },
        },
        { returnDocument: 'after', runValidators: true },
      ).lean();

      if (!updated) {
        next(
          httpError(
            409,
            'Payment for this appointment is already in progress or completed',
          ),
        );
        return;
      }
      payment = updated as unknown as Record<string, unknown>;
    } else {
      try {
        const created = await PaymentModel.create({
          appointment: new mongoose.Types.ObjectId(String(appointment._id)),
          patient: new mongoose.Types.ObjectId(req.user!.id),
          amount,
          currency: currencyUpper,
          method: 'card',
          status: 'pending',
          bookingReference,
        } as unknown as Partial<Payment>);
        payment = created.toObject() as unknown as Record<string, unknown>;
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          next(
            httpError(409, 'Payment for this appointment already exists'),
          );
          return;
        }
        throw error;
      }
    }

    const paymentId = String(payment._id);
    const frontendBase = getFrontendBaseUrl();
    const successUrl =
      env.STRIPE_SUCCESS_URL ??
      `${frontendBase}/payment/success?session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl =
      env.STRIPE_CANCEL_URL ?? `${frontendBase}/payment/cancel`;
    const metadata = {
      paymentId,
      appointmentId: bookingReference,
      bookingReference,
      patientId: String(req.user!.id),
      doctorId: String(appointment.doctor),
      departmentId: String(appointment.department),
    };

    let session: Stripe.Checkout.Session;

    try {
      const stripe = getStripe();
      session = await stripe.checkout.sessions.create({
        mode: 'payment',
        allowed_payment_method_types: ['card'],
        customer_email: req.user!.email,
        client_reference_id: bookingReference,
        line_items: [
          {
            price_data: {
              currency,
              product_data: {
                name: `WeCare Appointment ${bookingReference}`,
                description: 'Doctor consultation payment',
              },
              unit_amount: Math.round(amount * 100),
            },
            quantity: 1,
          },
        ],
        success_url: successUrl,
        cancel_url: cancelUrl,
        metadata,
        payment_intent_data: {
          metadata,
        },
      });
    } catch (error) {
      await PaymentModel.findByIdAndUpdate(paymentId, {
        $set: { status: 'failed', failedAt: new Date() },
      });
      next(httpError(502, 'Unable to create Stripe checkout session'));
      return;
    }

    if (!session.url) {
      await PaymentModel.findByIdAndUpdate(paymentId, {
        $set: { status: 'failed', failedAt: new Date() },
      });
      next(
        httpError(502, 'Stripe checkout session did not return a URL'),
      );
      return;
    }

    const paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id ?? null;

    const paymentUpdates: Record<string, unknown> = {
      status: 'pending',
      stripeSessionId: session.id,
      stripeCheckoutUrl: session.url,
      transactionId: session.id,
      amount:
        typeof session.amount_total === 'number'
          ? session.amount_total / 100
          : amount,
      currency:
        typeof session.currency === 'string'
          ? session.currency.toUpperCase()
          : currencyUpper,
      bookingReference:
        typeof session.client_reference_id === 'string' &&
        session.client_reference_id.length > 0
          ? session.client_reference_id
          : bookingReference,
      method: 'card',
    };
    if (paymentIntentId) {
      paymentUpdates.stripePaymentIntentId = paymentIntentId;
    }

    const updatedPayment = await PaymentModel.findByIdAndUpdate(
      paymentId,
      {
        $set: paymentUpdates,
        $unset: { paidAt: 1, failedAt: 1, cancelledAt: 1 },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!updatedPayment) {
      next(httpError(500, 'Failed to update payment record'));
      return;
    }

    res.status(201).json({
      success: true,
      message: 'Checkout session created successfully',
      checkoutUrl: session.url,
      url: session.url,
      sessionId: session.id,
      bookingReference: paymentUpdates.bookingReference,
      payment: serializePayment(
        updatedPayment as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

function getStripeObjectMetadata(object: unknown) {
  const record = object as Record<string, unknown> | null;
  const metadata = record?.metadata as
    | Record<string, unknown>
    | undefined;
  return {
    paymentId:
      typeof metadata?.paymentId === 'string'
        ? metadata.paymentId
        : undefined,
    appointmentId:
      typeof metadata?.appointmentId === 'string'
        ? metadata.appointmentId
        : undefined,
    bookingReference:
      typeof metadata?.bookingReference === 'string'
        ? metadata.bookingReference
        : undefined,
  };
}

type StripePaymentDoc = Record<string, unknown> & {
  _id: mongoose.Types.ObjectId;
};

async function findPaymentForStripeObject(
  object: unknown,
  sessionId?: string | null,
  paymentIntentId?: string | null,
): Promise<StripePaymentDoc | null> {
  const metadata = getStripeObjectMetadata(object);

  if (metadata.paymentId && mongoose.isValidObjectId(metadata.paymentId)) {
    const payment = await PaymentModel.findById(metadata.paymentId).lean();
    if (payment) return payment as unknown as StripePaymentDoc;
  }

  if (sessionId) {
    const payment = await PaymentModel.findOne({
      stripeSessionId: sessionId,
    }).lean();
    if (payment) return payment as unknown as StripePaymentDoc;
  }

  if (paymentIntentId) {
    const payment = await PaymentModel.findOne({
      stripePaymentIntentId: paymentIntentId,
    }).lean();
    if (payment) return payment as unknown as StripePaymentDoc;
  }

  if (
    metadata.appointmentId &&
    mongoose.isValidObjectId(metadata.appointmentId)
  ) {
    const payment = await PaymentModel.findOne({
      appointment: metadata.appointmentId,
    }).lean();
    if (payment) return payment as unknown as StripePaymentDoc;
  }

  return null;
}

type StripeWebhookOutcome =
  | 'processed'
  | 'duplicate'
  | 'not_found'
  | 'ignored';

async function markPaymentPaidFromStripe(
  stripeObject: Stripe.Checkout.Session | Stripe.PaymentIntent,
  event: Stripe.Event,
): Promise<StripeWebhookOutcome> {
  const objectType = String(
    (stripeObject as unknown as { object?: unknown }).object ?? '',
  );
  let sessionId: string | null = null;
  let paymentIntentId: string | null = null;
  let amount: number | null = null;
  let currency: string | null = null;
  let bookingReference: string | null = null;

  if (objectType === 'checkout.session') {
    const session = stripeObject as Stripe.Checkout.Session;
    sessionId = session.id;
    paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id ?? null;
    amount =
      typeof session.amount_total === 'number'
        ? session.amount_total / 100
        : null;
    currency =
      typeof session.currency === 'string'
        ? session.currency.toUpperCase()
        : null;
    bookingReference =
      typeof session.client_reference_id === 'string'
        ? session.client_reference_id
        : null;
  } else if (objectType === 'payment_intent') {
    const intent = stripeObject as Stripe.PaymentIntent;
    paymentIntentId = intent.id;
    if (
      typeof intent.amount_received === 'number' &&
      intent.amount_received > 0
    ) {
      amount = intent.amount_received / 100;
    } else if (typeof intent.amount === 'number') {
      amount = intent.amount / 100;
    }
    currency =
      typeof intent.currency === 'string'
        ? intent.currency.toUpperCase()
        : null;
  }

  const metadata = getStripeObjectMetadata(stripeObject);
  bookingReference =
    bookingReference ??
    metadata.bookingReference ??
    metadata.appointmentId ??
    null;

  const payment = await findPaymentForStripeObject(
    stripeObject,
    sessionId,
    paymentIntentId,
  );
  if (!payment) {
    return 'not_found';
  }

  if (payment.lastStripeEventId === event.id || payment.status === 'paid') {
    return 'duplicate';
  }

  const updates: Record<string, unknown> = {
    status: 'paid',
    method: 'card',
    paidAt: new Date(
      (typeof event.created === 'number'
        ? event.created
        : Math.floor(Date.now() / 1000)) * 1000,
    ),
    lastStripeEventId: event.id,
  };

  const transactionId =
    paymentIntentId ??
    sessionId ??
    (typeof payment.transactionId === 'string'
      ? payment.transactionId
      : null);
  if (transactionId) {
    updates.transactionId = transactionId;
  }
  if (sessionId) {
    updates.stripeSessionId = sessionId;
  }
  if (paymentIntentId) {
    updates.stripePaymentIntentId = paymentIntentId;
  }
  if (amount !== null) {
    updates.amount = Math.round(amount * 100) / 100;
  }
  if (currency) {
    updates.currency = currency;
  }
  if (bookingReference) {
    updates.bookingReference = bookingReference;
  }

  const updated = await PaymentModel.findOneAndUpdate(
    { _id: payment._id, status: { $ne: 'paid' } },
    {
      $set: updates,
      $unset: { failedAt: 1, cancelledAt: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean();

  return updated ? 'processed' : 'duplicate';
}

async function markPaymentFailedOrCancelled(
  stripeObject: Stripe.Checkout.Session | Stripe.PaymentIntent,
  event: Stripe.Event,
  target: 'failed' | 'cancelled',
): Promise<StripeWebhookOutcome> {
  const objectType = String(
    (stripeObject as unknown as { object?: unknown }).object ?? '',
  );
  let sessionId: string | null = null;
  let paymentIntentId: string | null = null;

  if (objectType === 'checkout.session') {
    const session = stripeObject as Stripe.Checkout.Session;
    sessionId = session.id;
    paymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id ?? null;
  } else if (objectType === 'payment_intent') {
    paymentIntentId = (stripeObject as Stripe.PaymentIntent).id;
  }

  const payment = await findPaymentForStripeObject(
    stripeObject,
    sessionId,
    paymentIntentId,
  );
  if (!payment) {
    return 'not_found';
  }

  if (
    payment.lastStripeEventId === event.id ||
    ['paid', 'refunded'].includes(String(payment.status))
  ) {
    return 'duplicate';
  }

  const timestamp = new Date(
    (typeof event.created === 'number'
      ? event.created
      : Math.floor(Date.now() / 1000)) * 1000,
  );
  const allowedStatuses: Array<'pending' | 'failed'> =
    target === 'failed' ? ['pending'] : ['pending', 'failed'];
  const updates: Record<string, unknown> = {
    status: target,
    lastStripeEventId: event.id,
    ...(target === 'failed'
      ? { failedAt: timestamp }
      : { cancelledAt: timestamp }),
  };

  if (sessionId) {
    updates.stripeSessionId = sessionId;
  }
  if (paymentIntentId) {
    updates.stripePaymentIntentId = paymentIntentId;
  }
  if (
    !payment.transactionId &&
    (paymentIntentId || sessionId)
  ) {
    updates.transactionId = paymentIntentId ?? sessionId;
  }

  const updated = await PaymentModel.findOneAndUpdate(
    {
      _id: payment._id,
      status: { $in: allowedStatuses },
    } as mongoose.QueryFilter<Payment>,
    { $set: updates },
    { returnDocument: 'after', runValidators: true },
  ).lean();

  return updated ? 'processed' : 'duplicate';
}

async function handleStripeWebhook(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!env.STRIPE_WEBHOOK_SECRET) {
      next(httpError(503, 'Stripe webhook is not configured'));
      return;
    }

    const signatureHeader = req.headers['stripe-signature'];
    const signature = Array.isArray(signatureHeader)
      ? signatureHeader[0]
      : signatureHeader;
    if (!signature || typeof signature !== 'string') {
      next(httpError(400, 'Missing Stripe signature'));
      return;
    }

    const payload = req.body;
    if (!Buffer.isBuffer(payload)) {
      next(httpError(400, 'Invalid Stripe webhook payload'));
      return;
    }

    let event: Stripe.Event;
    try {
      event = getStripe().webhooks.constructEvent(
        payload,
        signature,
        env.STRIPE_WEBHOOK_SECRET,
      );
    } catch {
      next(httpError(400, 'Invalid Stripe webhook signature'));
      return;
    }

    let outcome: StripeWebhookOutcome = 'ignored';

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (
          session.payment_status === undefined ||
          session.payment_status === 'paid' ||
          session.payment_status === 'no_payment_required'
        ) {
          outcome = await markPaymentPaidFromStripe(session, event);
        }
        break;
      }
      case 'checkout.session.async_payment_succeeded': {
        outcome = await markPaymentPaidFromStripe(
          event.data.object as Stripe.Checkout.Session,
          event,
        );
        break;
      }
      case 'payment_intent.succeeded': {
        outcome = await markPaymentPaidFromStripe(
          event.data.object as Stripe.PaymentIntent,
          event,
        );
        break;
      }
      case 'checkout.session.async_payment_failed':
      case 'payment_intent.payment_failed': {
        outcome = await markPaymentFailedOrCancelled(
          event.data.object as
            | Stripe.Checkout.Session
            | Stripe.PaymentIntent,
          event,
          'failed',
        );
        break;
      }
      case 'checkout.session.expired':
      case 'payment_intent.canceled': {
        outcome = await markPaymentFailedOrCancelled(
          event.data.object as
            | Stripe.Checkout.Session
            | Stripe.PaymentIntent,
          event,
          'cancelled',
        );
        break;
      }
      default:
        outcome = 'ignored';
        break;
    }

    res.status(200).json({
      received: true,
      eventId: event.id,
      type: event.type,
      processed: outcome === 'processed',
      duplicate: outcome === 'duplicate',
      status: outcome,
    });
  } catch (error) {
    next(error);
  }
}

function getPaymentPatientId(payment: Record<string, unknown>): string | null {
  if (isPaymentRecord(payment.patient)) {
    return String(payment.patient._id);
  }
  return payment.patient ? String(payment.patient) : null;
}

function getPaymentIdParam(req: Request): string | null {
  const raw = req.params.id ?? req.params.paymentId;
  return typeof raw === 'string' && mongoose.isValidObjectId(raw)
    ? raw
    : null;
}

async function findDetailedPayments(
  filter: mongoose.QueryFilter<Payment>,
  limit: number,
) {
  return PaymentModel.find(filter)
    .populate('patient', 'name email phone')
    .populate({
      path: 'appointment',
      select:
        'patient doctor department slot status consultationMode consultationFee reason createdAt updatedAt',
      populate: [
        {
          path: 'slot',
          select:
            'date startTime endTime consultationMode consultationFee status',
        },
        { path: 'department', select: 'name' },
        {
          path: 'doctor',
          select: 'specialization location user',
          populate: { path: 'user', select: 'name' },
        },
      ],
    })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
}

async function findDetailedPaymentById(id: string) {
  return PaymentModel.findById(id)
    .populate('patient', 'name email phone')
    .populate({
      path: 'appointment',
      select:
        'patient doctor department slot status consultationMode consultationFee reason createdAt updatedAt',
      populate: [
        {
          path: 'slot',
          select:
            'date startTime endTime consultationMode consultationFee status',
        },
        { path: 'department', select: 'name' },
        {
          path: 'doctor',
          select: 'specialization location user',
          populate: { path: 'user', select: 'name' },
        },
      ],
    })
    .lean();
}

async function findDetailedPaymentByAppointment(appointmentId: string) {
  return PaymentModel.findOne({ appointment: appointmentId })
    .populate('patient', 'name email phone')
    .populate({
      path: 'appointment',
      select:
        'patient doctor department slot status consultationMode consultationFee reason createdAt updatedAt',
      populate: [
        {
          path: 'slot',
          select:
            'date startTime endTime consultationMode consultationFee status',
        },
        { path: 'department', select: 'name' },
        {
          path: 'doctor',
          select: 'specialization location user',
          populate: { path: 'user', select: 'name' },
        },
      ],
    })
    .lean();
}

async function listPaymentHistory(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    if (user.role !== 'patient' && user.role !== 'admin') {
      next(httpError(403, 'Insufficient permissions'));
      return;
    }

    const filter: mongoose.QueryFilter<Payment> = {};
    if (user.role === 'patient') {
      filter.patient = new mongoose.Types.ObjectId(user.id);
    }

    const patientParam = getQueryString(
      req.query.patient ?? req.query.patientId,
    );
    if (patientParam !== undefined) {
      if (!mongoose.isValidObjectId(patientParam)) {
        next(httpError(400, 'Invalid patient id'));
        return;
      }
      if (user.role === 'patient' && patientParam !== user.id) {
        next(httpError(403, 'You can only view your own payment history'));
        return;
      }
      filter.patient = new mongoose.Types.ObjectId(patientParam);
    }

    const appointmentParam = getQueryString(
      req.query.appointment ?? req.query.appointmentId,
    );
    if (appointmentParam !== undefined) {
      if (!mongoose.isValidObjectId(appointmentParam)) {
        next(httpError(400, 'Invalid appointment id'));
        return;
      }
      filter.appointment = new mongoose.Types.ObjectId(appointmentParam);
    }

    const status = getQueryString(req.query.status)?.toLowerCase();
    if (status !== undefined) {
      if (!isPaymentStatusOption(status)) {
        next(httpError(400, 'Invalid payment status filter'));
        return;
      }
      filter.status = status;
    }

    const method = getQueryString(req.query.method)?.toLowerCase();
    if (method !== undefined) {
      if (!isPaymentMethodOption(method)) {
        next(httpError(400, 'Invalid payment method filter'));
        return;
      }
      filter.method = method;
    }

    const transactionId = getQueryString(
      req.query.transactionId ?? req.query.transactionReference,
    );
    if (transactionId !== undefined) {
      filter.transactionId = transactionId;
    }

    const from = parseAuditDateQuery(
      req.query.from ?? req.query.startDate,
      'from date',
    );
    const to = parseAuditDateQuery(
      req.query.to ?? req.query.endDate,
      'to date',
    );
    if (from && to && from.getTime() > to.getTime()) {
      next(httpError(400, 'from date cannot be after to date'));
      return;
    }
    if (from || to) {
      filter.createdAt = {
        ...(from ? { $gte: from } : {}),
        ...(to ? { $lte: to } : {}),
      };
    }

    const limit = parseLimitQuery(req.query.limit, 100, 200);
    const payments = await findDetailedPayments(filter, limit);
    const serialized = payments.map((payment) =>
      serializePayment(payment as unknown as Record<string, unknown>),
    );

    res.status(200).json({
      success: true,
      count: serialized.length,
      payments: serialized,
      paymentHistory: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function loadPayment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const paymentId = getPaymentIdParam(req);
    if (!paymentId) {
      next(httpError(400, 'Invalid payment id'));
      return;
    }

    const payment = await findDetailedPaymentById(paymentId);
    if (!payment) {
      next(httpError(404, 'Payment not found'));
      return;
    }

    res.locals.payment = payment;
    next();
  } catch (error) {
    next(error);
  }
}

function requirePaymentAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    next(httpError(401, 'Authentication required'));
    return;
  }

  const payment = res.locals.payment as
    | Record<string, unknown>
    | undefined;
  if (!payment) {
    next(httpError(404, 'Payment not found'));
    return;
  }

  if (req.user.role === 'admin') {
    next();
    return;
  }

  if (req.user.role === 'patient') {
    if (getPaymentPatientId(payment) !== req.user.id) {
      next(
        httpError(403, 'You do not have permission to access this payment'),
      );
      return;
    }
    next();
    return;
  }

  next(httpError(403, 'Insufficient permissions'));
}

function getPaymentById(_req: Request, res: Response): void {
  const payment = res.locals.payment as Record<string, unknown>;
  res.status(200).json({
    success: true,
    payment: serializePayment(payment),
  });
}

async function getPaymentByAppointment(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const user = req.user!;
    if (user.role !== 'patient' && user.role !== 'admin') {
      next(httpError(403, 'Insufficient permissions'));
      return;
    }

    const appointmentId = req.params.appointmentId;
    if (
      typeof appointmentId !== 'string' ||
      !mongoose.isValidObjectId(appointmentId)
    ) {
      next(httpError(400, 'Invalid appointment id'));
      return;
    }

    const payment = await findDetailedPaymentByAppointment(appointmentId);
    if (!payment) {
      next(httpError(404, 'Payment not found'));
      return;
    }

    const paymentRecord = payment as unknown as Record<string, unknown>;
    if (
      user.role === 'patient' &&
      getPaymentPatientId(paymentRecord) !== user.id
    ) {
      next(
        httpError(403, 'You do not have permission to access this payment'),
      );
      return;
    }

    res.status(200).json({
      success: true,
      payment: serializePayment(paymentRecord),
    });
  } catch (error) {
    next(error);
  }
}

function getPaymentReceipt(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  try {
    const payment = res.locals.payment as Record<string, unknown>;
    const serialized = serializePayment(payment);

    if (serialized.status !== 'paid') {
      next(
        httpError(
          409,
          'Receipt is only available for successful payments',
        ),
      );
      return;
    }

    const appointmentDetails = serialized.appointmentDetails as
      | Record<string, unknown>
      | null;
    const doctor = appointmentDetails?.doctor ?? null;
    const department = appointmentDetails?.department ?? null;

    const receipt = {
      receiptNumber: `WC-RCPT-${String(serialized.id).slice(-8).toUpperCase()}`,
      paymentId: serialized.id,
      appointmentId: serialized.appointmentId,
      bookingReference: serialized.bookingReference,
      transactionReference: serialized.transactionReference,
      transactionId: serialized.transactionId,
      stripeSessionId: serialized.stripeSessionId,
      stripePaymentIntentId: serialized.stripePaymentIntentId,
      amount: serialized.amount,
      currency: serialized.currency,
      method: serialized.method,
      status: serialized.status,
      paidAt: serialized.paidAt,
      paymentTimestamp: serialized.paymentTimestamp,
      patientId: serialized.patientId,
      patient: serialized.patientDetails,
      doctorId: serialized.doctorId,
      doctor,
      department,
      appointment: appointmentDetails,
      appointmentDate: serialized.appointmentDate,
      startTime: serialized.startTime,
      endTime: serialized.endTime,
      consultationMode: serialized.consultationMode,
      issuedAt: new Date().toISOString(),
    };

    res.status(200).json({
      success: true,
      message: 'Receipt retrieved successfully',
      receipt,
      payment: serialized,
    });
  } catch (error) {
    next(error);
  }
}

const paymentsRouter = express.Router();

paymentsRouter.use(requireAuth);
paymentsRouter.get('/', listPaymentHistory);
paymentsRouter.get('/history', listPaymentHistory);
paymentsRouter.get('/me', listPaymentHistory);
paymentsRouter.get(
  '/appointment/:appointmentId',
  requireRole('patient', 'admin'),
  getPaymentByAppointment,
);
paymentsRouter.get(
  '/:id/receipt',
  requireRole('patient', 'admin'),
  loadPayment,
  requirePaymentAccess,
  getPaymentReceipt,
);
paymentsRouter.get(
  '/:id',
  requireRole('patient', 'admin'),
  loadPayment,
  requirePaymentAccess,
  getPaymentById,
);
paymentsRouter.post(
  '/checkout-session',
  requireRole('patient'),
  validate({ body: paymentCheckoutSchema }),
  createCheckoutSession,
);
paymentsRouter.post(
  '/create-checkout-session',
  requireRole('patient'),
  validate({ body: paymentCheckoutSchema }),
  createCheckoutSession,
);
paymentsRouter.post(
  '/checkout',
  requireRole('patient'),
  validate({ body: paymentCheckoutSchema }),
  createCheckoutSession,
);
paymentsRouter.post(
  '/initiate',
  requireRole('patient'),
  validate({ body: paymentCheckoutSchema }),
  createCheckoutSession,
);

const AI_MEDICAL_DISCLAIMER =
  'This information is for general educational purposes only and is not a medical diagnosis, treatment plan, or emergency care. It is not a substitute for professional medical advice, diagnosis, or treatment. Always consult a qualified healthcare professional about your symptoms. If you think you may be experiencing a medical emergency, contact your local emergency services immediately.';

const aiAssistantRequestSchema = z
  .object({
    message: z.string().trim().min(2).max(2000).optional(),
    question: z.string().trim().min(2).max(2000).optional(),
    query: z.string().trim().min(2).max(2000).optional(),
    symptoms: z
      .union([
        z.string().trim().min(2).max(2000),
        z.array(z.string().trim().min(1).max(500)).min(1).max(20),
      ])
      .optional(),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(
        data.message ?? data.question ?? data.query ?? data.symptoms,
      ),
    {
      message:
        'message, question, query, or symptoms is required',
    },
  );

const AI_SYSTEM_PROMPT = [
  'You are the WeCare AI Health Assistant.',
  'Provide only general, preliminary health information based on the symptoms or health question provided by the user.',
  'Do not provide a medical diagnosis, do not state a definitive disease as the cause, and do not prescribe medications, dosages, or emergency treatment.',
  'Always encourage the user to consult a qualified healthcare professional for evaluation.',
  'If symptoms suggest a possible emergency, set urgency to "emergency", list warning signs in redFlags, and advise contacting local emergency services immediately without giving emergency treatment instructions.',
  'Recommend an appropriate medical department and/or specialist when suitable; use null when not applicable.',
  'Respond with a single valid JSON object containing exactly these keys: summary (string), guidance (array of strings), recommendedDepartment (string or null), recommendedSpecialist (string or null), urgency ("emergency" | "urgent" | "routine" | "self_care"), redFlags (array of strings).',
].join(' ');

let openAIClient: OpenAI | undefined;

function getOpenAIClient(): OpenAI {
  if (!env.OPENAI_API_KEY) {
    throw httpError(503, 'AI health assistant is not configured');
  }

  if (!openAIClient) {
    openAIClient = new OpenAI({
      apiKey: env.OPENAI_API_KEY,
      ...(env.OPENAI_BASE_URL ? { baseURL: env.OPENAI_BASE_URL } : {}),
      timeout: 20000,
      maxRetries: 1,
    });
  }

  return openAIClient;
}

function buildAssistantUserInput(body: Record<string, unknown>): string {
  const parts: string[] = [];
  const symptoms = body.symptoms;

  if (symptoms !== undefined) {
    const symptomText = Array.isArray(symptoms)
      ? symptoms.map((item) => String(item)).join(', ')
      : String(symptoms);
    if (symptomText.trim().length > 0) {
      parts.push(`Symptoms: ${symptomText.trim()}`);
    }
  }

  const question = body.question ?? body.message ?? body.query;
  if (typeof question === 'string' && question.trim().length > 0) {
    parts.push(`Question: ${question.trim()}`);
  }

  return parts.join('\n');
}

function cleanAiString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseAssistantContent(content: string) {
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: Record<string, unknown> | null = null;
  try {
    const candidate = JSON.parse(cleaned);
    if (
      candidate &&
      typeof candidate === 'object' &&
      !Array.isArray(candidate)
    ) {
      parsed = candidate as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  const fallbackText = cleaned || content.trim();
  const summary = parsed
    ? cleanAiString(parsed.summary) ??
      cleanAiString(parsed.reply) ??
      ''
    : fallbackText;

  let guidance: string[] = [];
  if (parsed) {
    if (Array.isArray(parsed.guidance)) {
      guidance = parsed.guidance
        .map((item) => cleanAiString(item))
        .filter((item): item is string => Boolean(item));
    } else {
      const singleGuidance = cleanAiString(parsed.guidance);
      if (singleGuidance) {
        guidance = [singleGuidance];
      }
    }
  }

  const recommendedDepartment = parsed
    ? cleanAiString(
        parsed.recommendedDepartment ??
          parsed.recommended_department ??
          parsed.department,
      )
    : null;
  const recommendedSpecialist = parsed
    ? cleanAiString(
        parsed.recommendedSpecialist ??
          parsed.recommended_specialist ??
          parsed.specialty ??
          parsed.specialist,
      )
    : null;

  const urgencyRaw = parsed
    ? cleanAiString(parsed.urgency)?.toLowerCase()
    : 'routine';
  const urgency =
    urgencyRaw &&
    ['emergency', 'urgent', 'routine', 'self_care'].includes(urgencyRaw)
      ? urgencyRaw
      : 'routine';

  let redFlags: string[] = [];
  if (parsed) {
    const rawRedFlags = parsed.redFlags ?? parsed.red_flags;
    if (Array.isArray(rawRedFlags)) {
      redFlags = rawRedFlags
        .map((item) => cleanAiString(item))
        .filter((item): item is string => Boolean(item));
    } else {
      const singleFlag = cleanAiString(rawRedFlags);
      if (singleFlag) {
        redFlags = [singleFlag];
      }
    }
  }

  const reply = summary || guidance[0] || fallbackText;
  return {
    reply,
    summary: summary || reply,
    guidance: guidance.length > 0 ? guidance : [reply],
    recommendedDepartment,
    recommendedSpecialist,
    recommendedSpecialty: recommendedSpecialist,
    urgency,
    redFlags,
  };
}

async function healthAssistant(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const userInput = buildAssistantUserInput(body);
    const client = getOpenAIClient();

    let content: string | null = null;

    try {
      const completion = await client.chat.completions.create({
        model: env.OPENAI_MODEL,
        temperature: 0.2,
        max_tokens: 700,
        messages: [
          { role: 'system', content: AI_SYSTEM_PROMPT },
          { role: 'user', content: userInput },
        ],
      });

      const rawContent = (
        completion.choices?.[0]?.message as
          | { content?: unknown }
          | undefined
      )?.content;

      if (typeof rawContent === 'string') {
        content = rawContent;
      } else if (Array.isArray(rawContent)) {
        content = rawContent
          .map((part) =>
            part &&
            typeof part === 'object' &&
            'text' in part &&
            typeof (part as { text?: unknown }).text === 'string'
              ? (part as { text: string }).text
              : '',
          )
          .join('');
      }
    } catch (error) {
      const providerStatus =
        typeof (error as { status?: unknown } | null)?.status === 'number'
          ? ` (status ${(error as { status: number }).status})`
          : '';
      console.error(
        `AI health assistant provider error${providerStatus}`,
      );
      next(
        httpError(
          502,
          'AI health assistant is temporarily unavailable. Please try again later.',
        ),
      );
      return;
    }

    if (typeof content !== 'string' || content.trim().length === 0) {
      next(
        httpError(502, 'AI health assistant returned an empty response'),
      );
      return;
    }

    const parsed = parseAssistantContent(content);

    res.status(200).json({
      success: true,
      reply: parsed.reply,
      answer: parsed.reply,
      summary: parsed.summary,
      guidance: parsed.guidance,
      recommendedDepartment: parsed.recommendedDepartment,
      recommendedSpecialist: parsed.recommendedSpecialist,
      recommendedSpecialty: parsed.recommendedSpecialty,
      urgency: parsed.urgency,
      redFlags: parsed.redFlags,
      disclaimer: AI_MEDICAL_DISCLAIMER,
      medicalDisclaimer: AI_MEDICAL_DISCLAIMER,
      isMedicalDiagnosis: false,
      advisoryOnly: true,
      provider: 'openai',
      model: env.OPENAI_MODEL,
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
}

const aiRouter = express.Router();

aiRouter.post(
  '/health-assistant',
  validate({ body: aiAssistantRequestSchema }),
  healthAssistant,
);
aiRouter.post(
  '/chat',
  validate({ body: aiAssistantRequestSchema }),
  healthAssistant,
);
aiRouter.post(
  '/health-guidance',
  validate({ body: aiAssistantRequestSchema }),
  healthAssistant,
);

const SUPPORT_TICKET_STATUSES = [
  'open',
  'in_progress',
  'resolved',
  'closed',
] as const;
const SUPPORT_TICKET_PRIORITIES = ['low', 'medium', 'high'] as const;

type SupportTicketStatus = (typeof SUPPORT_TICKET_STATUSES)[number];
type SupportTicketPriority = (typeof SUPPORT_TICKET_PRIORITIES)[number];

function isSupportTicketStatus(
  value: unknown,
): value is SupportTicketStatus {
  return (
    typeof value === 'string' &&
    (SUPPORT_TICKET_STATUSES as readonly string[]).includes(value)
  );
}

function isSupportTicketPriority(
  value: unknown,
): value is SupportTicketPriority {
  return (
    typeof value === 'string' &&
    (SUPPORT_TICKET_PRIORITIES as readonly string[]).includes(value)
  );
}

const supportTicketCreateSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    email: z
      .string()
      .trim()
      .max(254)
      .regex(/^\S+@\S+\.\S+$/, 'Invalid email address')
      .transform((value) => value.toLowerCase()),
    subject: z.string().trim().min(2).max(200),
    message: z.string().trim().min(5).max(5000),
    priority: z.enum(['low', 'medium', 'high']).optional(),
  })
  .strict();

const supportTicketUpdateSchema = z
  .object({
    status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
    priority: z.enum(['low', 'medium', 'high']).optional(),
    adminResponse: z.string().trim().max(5000).nullable().optional(),
    response: z.string().trim().max(5000).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one support ticket field is required',
  });

function serializeSupportTicket(ticket: Record<string, unknown>) {
  return {
    id: String(ticket._id),
    ticketNumber: `WC-SUP-${String(ticket._id).slice(-8).toUpperCase()}`,
    name: ticket.name ?? null,
    email: ticket.email ?? null,
    subject: ticket.subject ?? null,
    message: ticket.message ?? null,
    status: ticket.status ?? 'open',
    priority: ticket.priority ?? 'medium',
    adminResponse: ticket.adminResponse ?? null,
    response: ticket.adminResponse ?? null,
    createdAt: ticket.createdAt ?? null,
    updatedAt: ticket.updatedAt ?? null,
  };
}

async function createSupportTicket(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ticket = await SupportTicketModel.create({
      name: body.name,
      email: body.email,
      subject: body.subject,
      message: body.message,
      priority: body.priority ?? 'medium',
      status: 'open',
    } as unknown as Partial<SupportTicket>);

    const serialized = serializeSupportTicket(
      ticket.toObject() as unknown as Record<string, unknown>,
    );

    res.status(201).json({
      success: true,
      message: 'Support request submitted successfully',
      ticketId: serialized.id,
      ticket: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function listSupportTickets(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const filter: mongoose.QueryFilter<SupportTicket> = {};

    const status = getQueryString(req.query.status)?.toLowerCase();
    if (status !== undefined && status !== 'all') {
      if (!isSupportTicketStatus(status)) {
        next(httpError(400, 'Invalid support ticket status filter'));
        return;
      }
      filter.status = status;
    }

    const priority = getQueryString(req.query.priority)?.toLowerCase();
    if (priority !== undefined && priority !== 'all') {
      if (!isSupportTicketPriority(priority)) {
        next(httpError(400, 'Invalid support ticket priority filter'));
        return;
      }
      filter.priority = priority;
    }

    const email = getQueryString(req.query.email)?.toLowerCase();
    if (email !== undefined) {
      filter.email = email;
    }

    const search = getQueryString(req.query.search ?? req.query.q);
    if (search) {
      const pattern = { $regex: escapeRegExp(search), $options: 'i' };
      filter.$or = [
        { name: pattern },
        { email: pattern },
        { subject: pattern },
        { message: pattern },
      ];
    }

    const page = parsePageQuery(req.query.page);
    const limit = parseLimitQuery(req.query.limit, 100, 200);
    const skip = (page - 1) * limit;

    const [total, tickets] = await Promise.all([
      SupportTicketModel.countDocuments(filter),
      SupportTicketModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    res.status(200).json({
      success: true,
      count: tickets.length,
      page,
      limit,
      total,
      totalPages,
      pagination: {
        page,
        limit,
        skip,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1 && totalPages > 0,
      },
      tickets: tickets.map((ticket) =>
        serializeSupportTicket(
          ticket as unknown as Record<string, unknown>,
        ),
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function getSupportTicket(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid support ticket id'));
      return;
    }

    const ticket = await SupportTicketModel.findById(id).lean();
    if (!ticket) {
      next(httpError(404, 'Support ticket not found'));
      return;
    }

    res.status(200).json({
      success: true,
      ticket: serializeSupportTicket(
        ticket as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function updateSupportTicket(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid support ticket id'));
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};

    if (body.status !== undefined) {
      updates.status = body.status;
    }
    if (body.priority !== undefined) {
      updates.priority = body.priority;
    }

    const adminResponse =
      body.adminResponse !== undefined ? body.adminResponse : body.response;
    if (adminResponse !== undefined) {
      updates.adminResponse = adminResponse;
    }

    if (Object.keys(updates).length === 0) {
      next(httpError(400, 'No valid support ticket fields to update'));
      return;
    }

    const ticket = await SupportTicketModel.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: 'after', runValidators: true },
    ).lean();

    if (!ticket) {
      next(httpError(404, 'Support ticket not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Support ticket updated successfully',
      ticket: serializeSupportTicket(
        ticket as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

async function deleteSupportTicket(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const id = req.params.id;
    if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
      next(httpError(400, 'Invalid support ticket id'));
      return;
    }

    const ticket = await SupportTicketModel.findByIdAndDelete(id).lean();
    if (!ticket) {
      next(httpError(404, 'Support ticket not found'));
      return;
    }

    res.status(200).json({
      success: true,
      message: 'Support ticket deleted successfully',
      ticket: serializeSupportTicket(
        ticket as unknown as Record<string, unknown>,
      ),
    });
  } catch (error) {
    next(error);
  }
}

const supportRouter = express.Router();

supportRouter.post(
  '/',
  validate({ body: supportTicketCreateSchema }),
  createSupportTicket,
);

const savedSpecialistIdSchema = z
  .string()
  .trim()
  .refine((value) => mongoose.isValidObjectId(value), 'Invalid id');

const savedSpecialistCreateSchema = z
  .object({
    doctorId: savedSpecialistIdSchema.optional(),
    doctor: savedSpecialistIdSchema.optional(),
    specialistId: savedSpecialistIdSchema.optional(),
    specialist: savedSpecialistIdSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      Boolean(
        data.doctorId ?? data.doctor ?? data.specialistId ?? data.specialist,
      ),
    { message: 'doctorId is required' },
  );

function serializeSavedSpecialist(saved: Record<string, unknown>) {
  const doctorRecord = isPaymentRecord(saved.doctor) ? saved.doctor : null;
  const doctor = doctorRecord ? serializeDoctor(doctorRecord) : null;
  const userId = isPaymentRecord(saved.user)
    ? String(saved.user._id)
    : saved.user
      ? String(saved.user)
      : null;

  return {
    id: String(saved._id),
    userId,
    patient: userId,
    doctorId:
      doctor?.id ?? (saved.doctor ? String(saved.doctor) : null),
    doctor,
    specialist: doctor,
    savedAt: saved.createdAt ?? null,
    createdAt: saved.createdAt ?? null,
    updatedAt: saved.updatedAt ?? null,
  };
}

async function resolveSavedDoctor(value: unknown) {
  if (typeof value !== 'string' || !mongoose.isValidObjectId(value)) {
    throw httpError(400, 'Invalid doctor id');
  }

  const doctor =
    (await DoctorModel.findById(value).select('_id user').lean()) ??
    (await DoctorModel.findOne({
      user: new mongoose.Types.ObjectId(value),
    })
      .select('_id user')
      .lean());

  if (!doctor) {
    throw httpError(404, 'Specialist not found');
  }

  return doctor;
}

async function findPopulatedSavedSpecialistById(id: string) {
  return SavedSpecialistModel.findById(id)
    .populate({
      path: 'doctor',
      populate: [
        { path: 'user', select: 'name image' },
        { path: 'department', select: 'name description' },
      ],
    })
    .lean();
}

async function saveSpecialist(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const doctorRef =
      body.doctorId ??
      body.doctor ??
      body.specialistId ??
      body.specialist;
    const doctor = await resolveSavedDoctor(doctorRef);
    const userId = new mongoose.Types.ObjectId(req.user!.id);

    const existing = await SavedSpecialistModel.exists({
      user: userId,
      doctor: doctor._id,
    });
    if (existing) {
      next(httpError(409, 'Specialist is already saved'));
      return;
    }

    const saved = await SavedSpecialistModel.create({
      user: userId,
      doctor: new mongoose.Types.ObjectId(String(doctor._id)),
    } as unknown as Partial<SavedSpecialist>);
    const populated = await findPopulatedSavedSpecialistById(
      String(saved._id),
    );
    const serialized = serializeSavedSpecialist(
      populated as unknown as Record<string, unknown>,
    );

    res.status(201).json({
      success: true,
      message: 'Specialist saved successfully',
      savedSpecialist: serialized,
      specialist: serialized,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      next(httpError(409, 'Specialist is already saved'));
      return;
    }
    next(error);
  }
}

async function listSavedSpecialists(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const queryUserId = getQueryString(
      req.query.userId ?? req.query.user ?? req.query.patientId,
    );
    if (queryUserId !== undefined && queryUserId !== req.user!.id) {
      next(
        httpError(
          403,
          'You can only access your own saved specialists',
        ),
      );
      return;
    }

    const savedSpecialists = await SavedSpecialistModel.find({
      user: new mongoose.Types.ObjectId(req.user!.id),
    })
      .populate({
        path: 'doctor',
        populate: [
          { path: 'user', select: 'name image' },
          { path: 'department', select: 'name description' },
        ],
      })
      .sort({ createdAt: -1 })
      .lean();

    const serialized = savedSpecialists.map((saved) =>
      serializeSavedSpecialist(
        saved as unknown as Record<string, unknown>,
      ),
    );

    res.status(200).json({
      success: true,
      count: serialized.length,
      savedSpecialists: serialized,
      specialists: serialized,
    });
  } catch (error) {
    next(error);
  }
}

async function removeSavedSpecialist(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const candidate = req.params.id ?? req.params.doctorId;
    if (typeof candidate !== 'string' || !mongoose.isValidObjectId(candidate)) {
      next(httpError(400, 'Invalid saved specialist id'));
      return;
    }

    const userId = new mongoose.Types.ObjectId(req.user!.id);
    let saved = await SavedSpecialistModel.findOne({
      _id: candidate,
      user: userId,
    });

    if (!saved) {
      const existsForAnotherUser = await SavedSpecialistModel.exists({
        _id: candidate,
      });
      if (existsForAnotherUser) {
        next(
          httpError(
            403,
            'You do not have permission to access this saved specialist',
          ),
        );
        return;
      }

      let doctorId: mongoose.Types.ObjectId | null = null;

      if (await DoctorModel.exists({ _id: candidate })) {
        doctorId = new mongoose.Types.ObjectId(candidate);
      } else {
        const doctorByUser = await DoctorModel.findOne({
          user: new mongoose.Types.ObjectId(candidate),
        })
          .select('_id')
          .lean();
        if (doctorByUser) {
          doctorId = new mongoose.Types.ObjectId(
            String(doctorByUser._id),
          );
        }
      }

      if (!doctorId) {
        next(httpError(404, 'Saved specialist not found'));
        return;
      }

      saved = await SavedSpecialistModel.findOne({
        user: userId,
        doctor: doctorId,
      });
      if (!saved) {
        next(httpError(404, 'Saved specialist not found'));
        return;
      }
    }

    const deleted = await SavedSpecialistModel.findOneAndDelete({
      _id: saved._id,
      user: userId,
    })
      .populate({
        path: 'doctor',
        populate: [
          { path: 'user', select: 'name image' },
          { path: 'department', select: 'name description' },
        ],
      })
      .lean();

    if (!deleted) {
      next(httpError(404, 'Saved specialist not found'));
      return;
    }

    const serialized = serializeSavedSpecialist(
      deleted as unknown as Record<string, unknown>,
    );

    res.status(200).json({
      success: true,
      message: 'Saved specialist removed successfully',
      savedSpecialist: serialized,
      removed: serialized,
    });
  } catch (error) {
    next(error);
  }
}

const savedSpecialistsRouter = express.Router();

savedSpecialistsRouter.use(requireAuth);
savedSpecialistsRouter.get(
  '/',
  requireRole('patient'),
  listSavedSpecialists,
);
savedSpecialistsRouter.get(
  '/me',
  requireRole('patient'),
  listSavedSpecialists,
);
savedSpecialistsRouter.post(
  '/',
  requireRole('patient'),
  validate({ body: savedSpecialistCreateSchema }),
  saveSpecialist,
);
savedSpecialistsRouter.delete(
  '/doctor/:doctorId',
  requireRole('patient'),
  removeSavedSpecialist,
);
savedSpecialistsRouter.delete(
  '/:id',
  requireRole('patient'),
  removeSavedSpecialist,
);

const adminRouter = express.Router();

adminRouter.use(requireAuth, requireRole('admin'));
adminRouter.get('/departments', listAllDepartments);
adminRouter.post(
  '/departments',
  validate({ body: departmentCreateSchema }),
  createDepartment,
);
adminRouter.patch(
  '/departments/:id',
  validate({ body: departmentUpdateSchema }),
  updateDepartment,
);
adminRouter.delete('/departments/:id', deleteDepartment);
adminRouter.get('/specialties', listAllSpecialtiesAdmin);
adminRouter.post(
  '/specialties',
  validate({ body: specialtyCreateSchema }),
  createSpecialty,
);
adminRouter.patch(
  '/specialties/:id',
  validate({ body: specialtyUpdateSchema }),
  updateSpecialty,
);
adminRouter.delete('/specialties/:id', deleteSpecialty);

adminRouter.get('/doctor-applications', listDoctorApplications);
adminRouter.get('/doctors/applications', listDoctorApplications);
adminRouter.get('/doctors/:doctorId/application', getDoctorApplication);
adminRouter.patch('/doctors/:doctorId/approve', approveDoctorApplication);
adminRouter.patch('/doctors/:doctorId/reject', rejectDoctorApplication);
adminRouter.patch(
  '/doctors/:doctorId/toggle-verification',
  toggleDoctorVerification,
);
adminRouter.get('/doctors', listDoctors);
adminRouter.get('/doctors/:doctorId', getDoctorApplication);
adminRouter.patch(
  '/doctors/:doctorId',
  validateDoctorUpdate,
  updateDoctorProfile,
);
adminRouter.patch(
  '/doctors/:doctorId/verify',
  validate({ body: doctorVerificationSchema }),
  verifyDoctor,
);
adminRouter.patch(
  '/doctors/:doctorId/verification',
  validate({ body: doctorVerificationSchema }),
  verifyDoctor,
);

adminRouter.get('/users', listAdminUsers);
adminRouter.get('/users/:userId', getAdminUser);
adminRouter.patch(
  '/users/:userId',
  validate({ body: adminUserUpdateSchema }),
  updateAdminUser,
);
adminRouter.patch(
  '/users/:userId/role',
  validate({ body: adminUserRoleSchema }),
  updateAdminUserRole,
);
adminRouter.patch('/users/:userId/suspend', async (req, res, next) => {
  await setAdminUserActive(
    req,
    res,
    next,
    false,
    'User suspended successfully',
  );
});
adminRouter.patch('/users/:userId/reactivate', async (req, res, next) => {
  await setAdminUserActive(
    req,
    res,
    next,
    true,
    'User reactivated successfully',
  );
});
adminRouter.patch(
  '/users/:userId/status',
  validate({ body: adminUserStatusSchema }),
  updateAdminUserStatus,
);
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

adminRouter.get('/analytics', getGlobalAnalytics);
adminRouter.get('/analytics/global', getGlobalAnalytics);
adminRouter.get('/transactions', getTransactionAudit);
adminRouter.get('/transactions/audit', getTransactionAudit);
adminRouter.get('/payments', getTransactionAudit);
adminRouter.get(
  '/payments/:paymentId/receipt',
  loadPayment,
  requirePaymentAccess,
  getPaymentReceipt,
);
adminRouter.get(
  '/payments/:paymentId',
  loadPayment,
  requirePaymentAccess,
  getPaymentById,
);

adminRouter.get('/support-tickets', listSupportTickets);
adminRouter.get('/support-tickets/:id', getSupportTicket);
adminRouter.patch(
  '/support-tickets/:id',
  validate({ body: supportTicketUpdateSchema }),
  updateSupportTicket,
);
adminRouter.delete('/support-tickets/:id', deleteSupportTicket);
adminRouter.get('/support', listSupportTickets);
adminRouter.get('/support/:id', getSupportTicket);
adminRouter.patch(
  '/support/:id',
  validate({ body: supportTicketUpdateSchema }),
  updateSupportTicket,
);
adminRouter.delete('/support/:id', deleteSupportTicket);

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
apiRouter.use('/doctors', doctorsRouter);
apiRouter.use('/specialists', doctorsRouter);
apiRouter.use('/departments', departmentsRouter);
apiRouter.use('/specialties', specialtiesRouter);
apiRouter.use('/consultations', consultationsRouter);
apiRouter.use('/consultation-notes', consultationsRouter);
apiRouter.use('/prescriptions', prescriptionsRouter);
apiRouter.use('/patients', patientHistoryRouter);
apiRouter.use('/analytics', analyticsRouter);
apiRouter.use('/payments', paymentsRouter);
apiRouter.use('/ai', aiRouter);
apiRouter.use('/support', supportRouter);
apiRouter.use('/contact', supportRouter);
apiRouter.use('/saved-specialists', savedSpecialistsRouter);

function createApp(): Application {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, _res, next) => {
    ensureInitialized()
      .then(() => next())
      .catch(next);
  });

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

  const stripeWebhookPaths = [
    '/api/payments/webhook',
    '/api/payments/stripe/webhook',
    '/api/webhooks/stripe',
    '/api/v1/payments/webhook',
  ];
  for (const webhookPath of stripeWebhookPaths) {
    app.post(
      webhookPath,
      express.raw({ type: 'application/json' }),
      handleStripeWebhook,
    );
  }

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  app.use('/api/appointments', appointmentsRouter);
  app.use('/api/v1/appointments', appointmentsRouter);
  app.use('/api/slots', slotsRouter);
  app.use('/api/doctors', doctorsRouter);
  app.use('/api/specialists', doctorsRouter);
  app.use('/api/departments', departmentsRouter);
  app.use('/api/specialties', specialtiesRouter);
  app.use('/api/consultations', consultationsRouter);
  app.use('/api/consultation-notes', consultationsRouter);
  app.use('/api/prescriptions', prescriptionsRouter);
  app.use('/api/patients', patientHistoryRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/ai', aiRouter);
  app.use('/api/support', supportRouter);
  app.use('/api/contact', supportRouter);
  app.use('/api/saved-specialists', savedSpecialistsRouter);
  app.use('/api/v1', apiRouter);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

async function initialize(): Promise<void> {
  if (env.MONGODB_URI) {
    await connectDatabase();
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

let initializationPromise: Promise<void> | undefined;

function ensureInitialized(): Promise<void> {
  if (!initializationPromise) {
    initializationPromise = initialize().catch((error) => {
      initializationPromise = undefined;
      throw error;
    });
  }
  return initializationPromise;
}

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
  ensureInitialized()
    .then(() => startServer())
    .catch((error) => {
      console.error('Failed to start server:', error);
      process.exit(1);
    });
}

export default app;