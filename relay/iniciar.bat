@echo off
rem Inicia o relay (duplo clique). Libera a execucao do script SO nesta janela,
rem sem alterar a politica de seguranca do Windows. A chave vem de relay\.env.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0iniciar.ps1"
echo.
echo O relay parou. Pressione uma tecla para fechar.
pause >nul
