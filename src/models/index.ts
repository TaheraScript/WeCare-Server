import { model, Schema, type InferSchemaType } from 'mongoose';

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
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    phone: {
      type: String,
      trim: true,
      match: [/^\+?[0-9\s-]{7,20}$/, 'Invalid phone number'],
    },
    role: {
      type: String,
      enum: ['patient', 'doctor', 'admin'],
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
    avatarUrl: {
      type: String,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true, collection: 'users' },
);

userSchema.index({ role: 1, isActive: 1 });

export type User = InferSchemaType<typeof userSchema>;
export const UserModel = model<User>('User', userSchema);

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

export type Department = InferSchemaType<typeof departmentSchema>;
export const DepartmentModel = model<Department>(
  'Department',
  departmentSchema,
);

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

export type Doctor = InferSchemaType<typeof doctorSchema>;
export const DoctorModel = model<Doctor>('Doctor', doctorSchema);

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

export type AppointmentSlot = InferSchemaType<typeof appointmentSlotSchema>;
export const AppointmentSlotModel = model<AppointmentSlot>(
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

export type Appointment = InferSchemaType<typeof appointmentSchema>;
export const AppointmentModel = model<Appointment>(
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

export type Payment = InferSchemaType<typeof paymentSchema>;
export const PaymentModel = model<Payment>('Payment', paymentSchema);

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

export type Prescription = InferSchemaType<typeof prescriptionSchema>;
export const PrescriptionModel = model<Prescription>(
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

export type ConsultationNote = InferSchemaType<
  typeof consultationNoteSchema
>;
export const ConsultationNoteModel = model<ConsultationNote>(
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

export type SupportTicket = InferSchemaType<typeof supportTicketSchema>;
export const SupportTicketModel = model<SupportTicket>(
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

export type SavedSpecialist = InferSchemaType<typeof savedSpecialistSchema>;
export const SavedSpecialistModel = model<SavedSpecialist>(
  'SavedSpecialist',
  savedSpecialistSchema,
);
