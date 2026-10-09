@echo off
rem Autoriza o MangaLe a guardar capitulos no seu Google Drive (rode uma vez).
rem
rem  Jeito facil: ARRASTE o arquivo client_secret_....json (baixado do Google Cloud) para cima deste .bat.
rem  Ele copia o ID e a chave para relay\.env e ja abre o navegador para voce autorizar.
rem  Se o ID e a chave ja estiverem em relay\.env, e so dar duplo clique.
cd /d "%~dp0.."
node relay\drive-auth.js %*
echo.
pause
