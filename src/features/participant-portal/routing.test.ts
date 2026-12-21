// SPDX-License-Identifier: GPL-3.0-only
import test from "node:test";
import assert from "node:assert/strict";
import {registrationLocation,registrationHref} from "./routing.ts";
test("only an exact UUID entry is public and carries no credential query/hash",()=>{const id="1a2b3c4d-1234-4567-89ab-0123456789ab";assert.deepEqual(registrationLocation("/register/"+id.toUpperCase()),{kind:"public",eventId:id});assert.equal(registrationHref(id),"/register/"+id);for(const path of ["/register","/register/code","/register/"+id+"/self","/register/../events"])assert.deepEqual(registrationLocation(path),{kind:"invalid"});assert.deepEqual(registrationLocation("/register/"+id,"?code=secret"),{kind:"invalid"});assert.deepEqual(registrationLocation("/register/"+id,"","#secret"),{kind:"invalid"});assert.equal(registrationLocation("/events"),null);assert.throws(()=>registrationHref("../code"));});
