import { applicationCatalog, digest, type SqlReader } from "../staging/catalog.ts";
import { EnvironmentError } from "../config/env.ts";
import type { Catalog } from "./production-contract.ts";

// pg_dump/restore can flatten associative AND groups. Only these two exact,
// reviewed equivalent encodings are canonicalized; arbitrary expression changes
// and changed bounds/operators are still rejected. Nothing is executed.
const restoredCheckForms = [
  {
    "schema": "public",
    "table": "event_invitation",
    "name": "event_invitation_invited_email_check",
    "restored": "CHECK (((length(invited_email) >= 3) AND (length(invited_email) <= 254) AND (invited_email = lower(btrim(invited_email)))))",
    "canonical": "CHECK ((((length(invited_email) >= 3) AND (length(invited_email) <= 254)) AND (invited_email = lower(btrim(invited_email)))))"
  },
  {
    "schema": "public",
    "table": "template_application_receipt",
    "name": "template_application_receipt_identity_check",
    "restored": "CHECK ((((template_id = 'international-aikido-seminar'::text) AND (template_version = 1)) OR ((length(template_id) >= 10) AND (length(template_id) <= 100) AND (template_id ~ '^curated-[a-z][a-z0-9]*(-[a-z0-9]+)*$'::text) AND (template_version = 1)) OR ((template_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'::text) AND ((template_version >= 1) AND (template_version <= 2147483647)))))",
    "canonical": "CHECK ((((template_id = 'international-aikido-seminar'::text) AND (template_version = 1)) OR (((length(template_id) >= 10) AND (length(template_id) <= 100)) AND (template_id ~ '^curated-[a-z][a-z0-9]*(-[a-z0-9]+)*$'::text) AND (template_version = 1)) OR ((template_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'::text) AND ((template_version >= 1) AND (template_version <= 2147483647)))))"
  }
];

// One checked-out session. SELECT catalog state only; never create/repair schema.
export async function productionCatalog(database: SqlReader): Promise<Catalog> {
  const base = await applicationCatalog(database);
  // NULL relacl and an explicit owner-only default ACL have identical rights.
  // Resolve the PostgreSQL default rather than ignoring or loosening any grant.
  const tableAcls = (await database.query(`SELECT n.nspname,c.relname,
    coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,c.relowner))::text acl
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('public','budograph_private') AND c.relkind IN ('r','p','v','m','S','f')`)).rows;
  base.tables = base.tables!.map(value => {
    const row=value as Record<string,unknown>;
    return {...row,acl:tableAcls.find(a=>a.nspname===row.nspname&&a.relname===row.relname)?.acl};
  });
  base.constraints = base.constraints!.map(value => {
    const row=value as Record<string,unknown>;
    const variant=restoredCheckForms.find(v=>v.schema===row.nspname&&v.table===row.relname&&v.name===row.conname&&v.restored===row.definition);
    return variant ? {...row,definition:variant.canonical} : row;
  });
  const triggerModes = (await database.query(`SELECT n.nspname,c.relname,t.tgname,t.tgenabled
    FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('public','budograph_private') AND NOT t.tgisinternal ORDER BY 1,2,3`)).rows;
  const indexStates = (await database.query(`SELECT n.nspname,c.relname,i.indisvalid,i.indisready,i.indislive
    FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('public','budograph_private')
    AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
    ORDER BY 1,2`)).rows;
  return { ...base, triggerModes, indexStates };
}

export async function verifyProductionCatalog(database: SqlReader, expected: Catalog) {
  const actual = await productionCatalog(database);
  if (digest(actual) !== digest(expected))
    throw new EnvironmentError("Production catalog ownership/ACL/RLS/constraints/functions/triggers/indexes drift; STOP.");
  return { tables: actual.tables!.length, catalogSha256: digest(actual) };
}
