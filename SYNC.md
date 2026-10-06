# Sincronizar favoritos e "continuar lendo" (login com Google)

O app usa o **Firebase** (Google): Authentication para o login e Firestore para guardar
seus dados. O plano grátis (Spark) não pede cartão e sobra para uso pessoal.

Sem configurar nada disto, o app continua funcionando normalmente — só que os dados
ficam locais em cada aparelho.

## 1. Criar o projeto

1. Acesse [console.firebase.google.com](https://console.firebase.google.com) com sua conta Google.
2. **Adicionar projeto** → nome `mangale` → pode desativar o Google Analytics → **Criar**.

## 2. Ativar o login com Google

1. Menu **Build → Authentication → Começar**.
2. Aba **Sign-in method** → **Google** → ativar → escolha seu e-mail de suporte → **Salvar**.
3. Aba **Settings → Authorized domains** → **Add domain** → coloque o domínio do seu site
   no Render (ex.: `mangale-n10o.onrender.com`). `localhost` já vem liberado.

## 3. Criar o banco (Firestore)

1. Menu **Build → Firestore Database → Criar banco de dados**.
2. Escolha uma região (ex.: `southamerica-east1`) → **Modo de produção**.
3. Aba **Regras** → cole o texto abaixo → **Publicar**. Ele garante que cada pessoa só
   lê e grava os próprios dados:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{uid} {
      allow read, write: if request.auth != null && request.auth.uid == uid;
    }
  }
}
```

## 4. Copiar a configuração para o app

1. **Configurações do projeto** (engrenagem) → **Seus apps** → ícone **`</>` (Web)** →
   apelido `mangale` → **Registrar app**.
2. Copie o objeto `firebaseConfig` que aparece e cole em `public/firebase-config.js`:

```js
window.FIREBASE_CONFIG = {
  apiKey: "...",
  authDomain: "...",
  projectId: "...",
  appId: "..."
};
```

3. Faça commit e push (o Render atualiza sozinho). Esses valores não são segredo; a
   proteção são as regras do passo 3.

## Como funciona

- Aparece o botão **Entrar com Google** no topo. Depois de logar, favoritos e "continuar
  lendo" sincronizam sozinhos entre todos os aparelhos em que você entrar com a mesma conta.
- Ao entrar pela primeira vez, o que já existe no aparelho é enviado para a conta
  (nada é perdido) e mesclado com o que houver na nuvem.
- Conflitos: vale a alteração mais recente de cada obra.
- Toque na foto/nome no topo para ver a conta conectada, **Trocar de conta** ou **Sair**.
  Sair não apaga nada, nem local nem na nuvem.
- Erro `auth/unauthorized-domain`: o endereço que você abriu (ex.: IP do computador, outro
  domínio) precisa estar em **Authentication → Settings → Authorized domains**. Abra o app
  pelo domínio do Render no celular, ou adicione o domínio usado.
