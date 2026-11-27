"use client";
import { AuthScreen } from '../../../packages/app/src/AuthScreen';
export default function ErrorPage({reset}:{reset:()=>void}) { return <AuthScreen actions={[{label:'Открыть заметки',onPress:reset}]} error="Не удалось открыть приложение. Попробуй ещё раз." brandImageSource={{uri:'/brand/app-192.png'}} />; }
