export function retainPlayerDialog(dialog:HTMLDialogElement,page:Document=document,viewport:Window=window) {
  const restore=()=>{
    if(page.visibilityState==='visible'&&dialog.isConnected&&!dialog.open)dialog.showModal();
  };
  dialog.showModal();
  page.addEventListener('visibilitychange',restore);
  page.addEventListener('resume',restore);
  viewport.addEventListener('pageshow',restore);
  return()=>{
    page.removeEventListener('visibilitychange',restore);
    page.removeEventListener('resume',restore);
    viewport.removeEventListener('pageshow',restore);
    dialog.close();
  };
}
