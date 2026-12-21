// SPDX-License-Identifier: GPL-3.0-only
const id="([a-f\\d]{8}(?:-[a-f\\d]{4}){3}-[a-f\\d]{12})";
const publicRoute=new RegExp("^/register/"+id+"/?$","i");
export function registrationLocation(pathname:string,search="",hash=""): {kind:"public";eventId:string}|{kind:"invalid"}|null{
 if(!pathname.startsWith("/register"))return null;
 const match=publicRoute.exec(pathname);
 return match&&!search&&!hash?{kind:"public",eventId:match[1].toLowerCase()}:{kind:"invalid"};
}
export function registrationHref(eventId:string){if(!new RegExp("^"+id+"$","i").test(eventId))throw Error("Invalid Event route");return "/register/"+eventId.toLowerCase();}
