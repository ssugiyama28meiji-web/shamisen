/* 共有の公演を保存する Firebase のプロジェクト。
   ここに入れておくと、使う人は何も設定しなくても「共有」で公演を作れて、共有のリンクも短くなる。
   null のあいだは、これまでどおりアプリの画面で設定する。

   例： export const SHARED = { p: 'プロジェクトID（projectId）', k: 'apiKey' };

   - どちらも Firebase が公開を前提にしている値で、パスワードではない。守っているのは firestore.rules。
   - 一度決めたら変えない。短い共有リンク（#c=…）は、ここのプロジェクトを開く。 */
export const SHARED = { p: 'shamisen-seating', k: 'AIzaSyA2L-TRWoH94QyMKYCNHPg-zHpT_Kr0uLU' };
