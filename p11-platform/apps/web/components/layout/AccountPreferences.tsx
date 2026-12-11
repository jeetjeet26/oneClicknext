"use client"
import{createContext,useContext,useEffect,type ReactNode}from'react'
import type{Appearance}from'@/utils/account-settings/contracts'
const ActorContext=createContext('')
export const useAccountActor=()=>useContext(ActorContext)
const TimeZoneContext=createContext('UTC')
export function AccountPreferences({actorId,appearance,timeZone,children}:{actorId:string;appearance:Appearance|null;timeZone:string;children:ReactNode}){
 const accent=appearance?.accentColor
 useEffect(()=>{if(accent)document.documentElement.dataset.accent=accent;return()=>{delete document.documentElement.dataset.accent}},[actorId,accent])
 return<ActorContext.Provider value={actorId}><TimeZoneContext.Provider value={timeZone}>{children}</TimeZoneContext.Provider></ActorContext.Provider>
}
export const useAccountTimeZone=()=>useContext(TimeZoneContext)
export function accountDate(value:string,timeZone:string){const date=new Date(value);return Number.isNaN(date.getTime())?'Date unavailable':date.toLocaleString('en-US',{timeZone})}
