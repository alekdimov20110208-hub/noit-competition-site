import {useCallback} from 'react';
import {RuntimeProvider} from './providers/runtime.tsx';
import {SeminarPreviewContent} from './SeminarPreviewContent.tsx';
import './seminar.css';
export function SeminarPreviewPage({authorize}:{authorize:()=>Promise<unknown>}){
 const verify=useCallback(async()=>{await authorize();},[authorize]);
 return <RuntimeProvider authorize={verify}><SeminarPreviewContent/></RuntimeProvider>;
}
