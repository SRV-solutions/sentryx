/**
 * Punto único de carga de modelos y asociaciones. Importar desde acá garantiza que las
 * asociaciones estén definidas antes de cualquier consulta.
 */
import { sequelize } from '../config/database';

import User from './User';
import Role from './Role';
import Permission from './Permission';
import RolePermission from './RolePermission';
import UserRole from './UserRole';
import Notification from './Notification';
import UserNotification from './UserNotification';
import PasswordResetToken from './PasswordResetToken';
import UserSession from './UserSession';
import LoginLinkToken from './LoginLinkToken';

import { School, Level, AcademicYear, Division, Subject, TeachingAssignment } from './school/structure';
import { Student, Enrollment, StudentGuardian } from './school/people';
import { GradingPeriod, Grade, ReportCardPublication } from './school/academics';
import { Attendance, AttendanceRule, Alert } from './school/attendance';
import { Announcement, AnnouncementRecipient, Thread, ThreadParticipant, ThreadMessage } from './school/communication';
import { AuditLog, ActivityLog, SupportReport, DeviceToken, UserAvatar } from './school/system';
import { FileAsset, ClassroomPost } from './school/classroom';
import { AccessPeriod, BillingStatement, SchoolInvoice } from './school/billing';
import { Channel, ChannelMessage, ChannelRead, ChannelMute } from './school/channels';
import { PlanAssignment, PlanRequest } from './school/plans';
import { SchoolContract } from './school/contracts';
import { PaymentAccount, FeeBatch, FeeCharge, PaymentProof } from './school/payments';
import { ArcaIssuer, FiscalInvoice, PlatformSetting, SchoolInvoicePayment } from './school/fiscal';
import { EnrollmentCertificate, ConsentForm, ConsentResponse } from './school/documents';
import { ReportCardTemplate, ReportIndicator, IndicatorGrade, StudentReportData } from './school/reportCards';
import { PoeSheet, PoeEntry } from './school/poe';
import { PromotionProposal, PendingSubject } from './school/promotion';
import { StaffPosition, PayrollReceipt } from './school/staff';
import { TeacherAbsence } from './school/absences';
import { SchoolEvent, EventManager, EventPost } from './school/events';
import { ConductRecord } from './school/conduct';
import { SubjectProgram, ProgramUnit, Quiz, QuizAssignment, QuizAttempt, LiveGame, LivePlayer, LiveAnswer } from './school/teaching';

let associated = false;

export const associateModels = () => {
  if (associated) return;
  associated = true;

  // --- Roles y permisos: un usuario tiene muchos roles; un rol tiene muchos permisos ---
  Role.belongsToMany(Permission, { through: RolePermission, foreignKey: 'roleId', otherKey: 'permissionId' });
  Permission.belongsToMany(Role, { through: RolePermission, foreignKey: 'permissionId', otherKey: 'roleId' });

  // --- Cuentas y notificaciones ---
  User.associate();
  Notification.associate();
  UserNotification.associate();
  PasswordResetToken.associate();
  UserSession.associate();
  LoginLinkToken.associate();

  const req = (name: string) => ({ foreignKey: { name, allowNull: false }, onDelete: 'CASCADE' as const });
  const opt = (name: string) => ({ foreignKey: { name, allowNull: true }, onDelete: 'SET NULL' as const });

  // --- Estructura ---
  for (const M of [Level, AcademicYear, Division, Subject, TeachingAssignment, Student, GradingPeriod, Grade,
    ReportCardPublication, Attendance, AttendanceRule, Alert, Announcement, Thread, FileAsset, ClassroomPost]) {
    (M as any).belongsTo(School, req('schoolId'));
  }
  School.hasMany(Level, req('schoolId'));

  Division.belongsTo(Level, req('levelId'));
  Division.belongsTo(AcademicYear, req('academicYearId'));
  Level.hasMany(Division, req('levelId'));
  Subject.belongsTo(Level, req('levelId'));

  TeachingAssignment.belongsTo(Division, req('divisionId'));
  TeachingAssignment.belongsTo(Subject, req('subjectId'));
  TeachingAssignment.belongsTo(User, { ...req('teacherId'), as: 'Teacher' });
  Division.hasMany(TeachingAssignment, req('divisionId'));

  UserRole.belongsTo(User, req('userId'));
  UserRole.belongsTo(School, opt('schoolId'));
  UserRole.belongsTo(Level, opt('levelId'));
  User.hasMany(UserRole, req('userId'));

  // --- Personas ---
  Enrollment.belongsTo(Student, req('studentId'));
  Enrollment.belongsTo(Division, req('divisionId'));
  Enrollment.belongsTo(AcademicYear, req('academicYearId'));
  Student.hasMany(Enrollment, req('studentId'));
  Division.hasMany(Enrollment, req('divisionId'));

  StudentGuardian.belongsTo(Student, req('studentId'));
  StudentGuardian.belongsTo(User, req('userId'));
  Student.hasMany(StudentGuardian, { ...req('studentId'), as: 'Guardians' });
  User.hasMany(StudentGuardian, { ...req('userId'), as: 'Children' });

  // --- Académico ---
  GradingPeriod.belongsTo(Level, req('levelId'));
  GradingPeriod.belongsTo(AcademicYear, req('academicYearId'));
  Grade.belongsTo(Student, req('studentId'));
  Grade.belongsTo(Subject, req('subjectId'));
  Grade.belongsTo(Division, req('divisionId'));
  Grade.belongsTo(GradingPeriod, req('periodId'));
  Grade.belongsTo(User, { foreignKey: { name: 'updatedById', allowNull: false }, as: 'UpdatedBy' });
  ReportCardPublication.belongsTo(Division, req('divisionId'));
  ReportCardPublication.belongsTo(GradingPeriod, req('periodId'));
  ReportCardPublication.belongsTo(User, { foreignKey: { name: 'publishedById', allowNull: false }, as: 'PublishedBy' });

  // --- Asistencia y alertas ---
  Attendance.belongsTo(Student, req('studentId'));
  Attendance.belongsTo(Division, req('divisionId'));
  Attendance.belongsTo(User, { foreignKey: { name: 'recordedById', allowNull: false }, as: 'RecordedBy' });
  AttendanceRule.belongsTo(Level, opt('levelId'));
  Alert.belongsTo(Student, req('studentId'));
  Alert.belongsTo(AttendanceRule, req('ruleId'));
  Alert.belongsTo(User, { ...opt('handledById'), as: 'HandledBy' });

  // --- Comunicación ---
  Announcement.belongsTo(User, { ...req('authorId'), as: 'Author' });
  Announcement.hasMany(AnnouncementRecipient, req('announcementId'));
  AnnouncementRecipient.belongsTo(Announcement, req('announcementId'));
  AnnouncementRecipient.belongsTo(User, req('userId'));

  Thread.belongsTo(Student, opt('studentId'));
  Thread.belongsTo(Announcement, { foreignKey: 'announcementId' });
  Announcement.hasMany(Thread, { foreignKey: 'announcementId', as: 'Replies' });
  Thread.belongsTo(User, { ...req('createdById'), as: 'CreatedBy' });
  Thread.hasMany(ThreadParticipant, { ...req('threadId'), as: 'Participants' });
  Thread.hasMany(ThreadMessage, req('threadId'));
  ThreadParticipant.belongsTo(Thread, req('threadId'));
  ThreadParticipant.belongsTo(User, req('userId'));
  ThreadMessage.belongsTo(Thread, req('threadId'));
  ThreadMessage.belongsTo(User, { ...req('senderId'), as: 'Sender' });

  DeviceToken.belongsTo(User, req('userId'));
  SupportReport.belongsTo(User, { foreignKey: 'userId', as: 'Reporter' });
  AuditLog.belongsTo(User, { foreignKey: 'userId', constraints: false });
  ActivityLog.belongsTo(User, { foreignKey: 'userId', constraints: false });

  // --- Aulas y archivos ---
  FileAsset.belongsTo(User, { ...req('uploaderId'), as: 'Uploader' });
  FileAsset.belongsTo(Division, opt('divisionId'));
  FileAsset.belongsTo(Subject, opt('subjectId'));
  ClassroomPost.belongsTo(Division, req('divisionId'));
  ClassroomPost.belongsTo(Subject, opt('subjectId'));
  ClassroomPost.belongsTo(User, { ...req('authorId'), as: 'Author' });
  Division.hasMany(ClassroomPost, req('divisionId'));

  // --- Canales de curso ---
  Channel.belongsTo(Division, { foreignKey: 'divisionId' });
  Channel.belongsTo(Subject, { foreignKey: 'subjectId' });
  ChannelMessage.belongsTo(User, { foreignKey: 'senderId', as: 'Sender' });

  // --- Facturación y planes ---
  AccessPeriod.belongsTo(User, { foreignKey: 'userId', constraints: false });
  PlanAssignment.belongsTo(User, { foreignKey: 'userId' });
  PlanRequest.belongsTo(User, { foreignKey: 'userId' });

  // --- Personal: legajo y recibos ---
  StaffPosition.belongsTo(User, { foreignKey: 'userId' });
  TeacherAbsence.belongsTo(User, { foreignKey: 'teacherId', as: 'Teacher' });
  StaffPosition.belongsTo(Level, { foreignKey: 'levelId', constraints: false });
  PayrollReceipt.belongsTo(User, { foreignKey: 'userId' });
  PayrollReceipt.belongsTo(FileAsset, { foreignKey: 'fileId', constraints: false });
  // Cobro de cuotas por transferencia
  FeeCharge.belongsTo(Student, { foreignKey: 'studentId' });
  Student.hasMany(FeeCharge, { foreignKey: 'studentId' });
  FeeCharge.belongsTo(FeeBatch, { foreignKey: 'batchId', constraints: false });
  PaymentProof.belongsTo(User, { foreignKey: 'payerId', as: 'Payer' });
  PaymentProof.belongsTo(FileAsset, { foreignKey: 'fileId', constraints: false });
  EnrollmentCertificate.belongsTo(Student, { foreignKey: 'studentId' });
  ConsentForm.hasMany(ConsentResponse, { foreignKey: 'formId' });
  ConsentResponse.belongsTo(ConsentForm, { foreignKey: 'formId' });
  ConsentResponse.belongsTo(Student, { foreignKey: 'studentId' });
  // Boletín configurable: criterios por área y sus valoraciones
  IndicatorGrade.belongsTo(ReportIndicator, { foreignKey: 'indicatorId', constraints: false });
  // Cierre de año: docente a cargo del curso, OK docente y materias pendientes
  Division.belongsTo(User, { foreignKey: 'homeroomTeacherId', as: 'HomeroomTeacher', constraints: false });
  PromotionProposal.belongsTo(User, { foreignKey: 'proposedById', as: 'ProposedBy', constraints: false });
  PendingSubject.belongsTo(Student, { foreignKey: 'studentId', constraints: false });
  PendingSubject.belongsTo(Subject, { foreignKey: 'subjectId', constraints: false });
  PendingSubject.belongsTo(User, { foreignKey: 'teacherId', as: 'Teacher', constraints: false });
  PendingSubject.belongsTo(AcademicYear, { foreignKey: 'originYearId', as: 'OriginYear', constraints: false });

  // --- Calendario ---
  SchoolEvent.hasMany(EventManager, { foreignKey: 'eventId', as: 'Managers' });
  EventManager.belongsTo(SchoolEvent, { foreignKey: 'eventId' });
  EventManager.belongsTo(User, { foreignKey: 'userId' });
  SchoolEvent.hasMany(EventPost, { foreignKey: 'eventId' });
  EventPost.belongsTo(User, { foreignKey: 'authorId', as: 'Author' });

  // --- Convivencia ---
  ConductRecord.belongsTo(User, { foreignKey: 'createdById', as: 'CreatedBy' });
  ConductRecord.belongsTo(Subject, { foreignKey: 'subjectId' });
  ConductRecord.belongsTo(Division, { foreignKey: 'divisionId' });
  Student.hasMany(ConductRecord, { foreignKey: 'studentId' });

  // --- Programas y juegos ---
  SubjectProgram.hasMany(ProgramUnit, { foreignKey: 'programId', as: 'Units' });
  SubjectProgram.belongsTo(Subject, { foreignKey: 'subjectId' });
  SubjectProgram.belongsTo(Division, { foreignKey: 'divisionId' });
  SubjectProgram.belongsTo(User, { foreignKey: 'authorId', as: 'Author' });
  ProgramUnit.belongsTo(SubjectProgram, { foreignKey: 'programId' });
  Quiz.belongsTo(Subject, { foreignKey: 'subjectId' });
  Quiz.belongsTo(ProgramUnit, { foreignKey: 'programUnitId' });
  Quiz.belongsTo(User, { foreignKey: 'authorId', as: 'Author' });
  Quiz.hasMany(QuizAssignment, { foreignKey: 'quizId' });
  QuizAssignment.belongsTo(Quiz, { foreignKey: 'quizId' });
  QuizAssignment.belongsTo(Division, { foreignKey: 'divisionId' });
  QuizAssignment.hasMany(QuizAttempt, { foreignKey: 'assignmentId' });
  QuizAttempt.belongsTo(QuizAssignment, { foreignKey: 'assignmentId' });
  QuizAttempt.belongsTo(Student, { foreignKey: 'studentId' });
  LiveGame.hasMany(LivePlayer, { foreignKey: 'gameId' });
  LivePlayer.belongsTo(LiveGame, { foreignKey: 'gameId' });
};

associateModels();

export {
  sequelize,
  User, Role, Permission, RolePermission, UserRole, Notification, UserNotification, PasswordResetToken, UserSession, LoginLinkToken,
  School, Level, AcademicYear, Division, Subject, TeachingAssignment,
  Student, Enrollment, StudentGuardian, GradingPeriod, Grade, ReportCardPublication,
  Attendance, AttendanceRule, Alert, Announcement, AnnouncementRecipient, Thread, ThreadParticipant, ThreadMessage,
  AuditLog, ActivityLog, SupportReport, DeviceToken, UserAvatar, FileAsset, ClassroomPost, AccessPeriod, BillingStatement, SchoolInvoice,
  Channel, ChannelMessage, ChannelRead, ChannelMute,
  PlanAssignment, PlanRequest, StaffPosition, PayrollReceipt, TeacherAbsence, SchoolEvent, EventManager, EventPost,
  SubjectProgram, ProgramUnit, Quiz, QuizAssignment, QuizAttempt, LiveGame, LivePlayer, LiveAnswer,
  ConductRecord, SchoolContract, PaymentAccount, FeeBatch, FeeCharge, PaymentProof, EnrollmentCertificate, ConsentForm, ConsentResponse,
  ReportCardTemplate, ReportIndicator, IndicatorGrade, StudentReportData, PoeSheet, PoeEntry,
  PromotionProposal, PendingSubject,
  ArcaIssuer, FiscalInvoice, PlatformSetting, SchoolInvoicePayment,
};
