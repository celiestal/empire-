/** A record as returned by the SAM.gov Get Opportunities API v2 (fields we use; others kept in `raw`). */
export interface SamRawOpportunity {
  noticeId: string;
  title?: string | null;
  solicitationNumber?: string | null;
  fullParentPathName?: string | null;
  fullParentPathCode?: string | null;
  department?: string | null;
  subTier?: string | null;
  office?: string | null;
  postedDate?: string | null;
  type?: string | null;
  baseType?: string | null;
  archiveType?: string | null;
  archiveDate?: string | null;
  typeOfSetAsideDescription?: string | null;
  typeOfSetAside?: string | null;
  responseDeadLine?: string | null;
  reponseDeadLine?: string | null;
  naicsCode?: string | null;
  classificationCode?: string | null;
  active?: string | null;
  award?: unknown;
  pointOfContact?: SamPointOfContact[] | null;
  description?: string | null;
  officeAddress?: unknown;
  placeOfPerformance?: unknown;
  additionalInfoLink?: string | null;
  uiLink?: string | null;
  resourceLinks?: string[] | null;
  [key: string]: unknown;
}

export interface SamPointOfContact {
  fax?: string | null;
  type?: string | null;
  email?: string | null;
  phone?: string | null;
  title?: string | null;
  fullName?: string | null;
}

export interface SamSearchResponse {
  totalRecords: number;
  limit: number;
  offset: number;
  opportunitiesData: SamRawOpportunity[];
}

/** The normalized form we store and diff. */
export interface NormalizedOpportunity {
  noticeId: string;
  solicitationNumber: string | null;
  title: string;
  noticeType: string | null;
  baseType: string | null;
  agencyPath: string | null;
  agencyPathCode: string | null;
  department: string | null;
  subtier: string | null;
  office: string | null;
  postedAt: string | null;
  responseDeadlineRaw: string | null;
  responseDeadlineUtc: string | null;
  active: boolean | null;
  setAsideCode: string | null;
  setAside: string | null;
  naics: string | null;
  psc: string | null;
  placeOfPerformance: unknown;
  officeAddress: unknown;
  pointsOfContact: SamPointOfContact[];
  award: unknown;
  uiLink: string | null;
  descriptionUrl: string | null;
  resourceLinks: string[];
}

export interface FieldChange {
  field: keyof NormalizedOpportunity;
  before: unknown;
  after: unknown;
  /** Changes to deadline, documents, place of performance, set-aside etc. need the owner's attention. */
  critical: boolean;
}
