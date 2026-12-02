# Réponses Health liées à leur requête

2 décembre2026. Décision ADAPTER la page existante avec générationmonotone,
sans dépendance/API nouvelle. Score/partage effacés àédition code/langue,
réponses obsolètes ignorées après fetch/JSON/catch/unmount. Clipboard etminuteur
protégés ; email/sessionresteexclusif pour éviter doublesrotationsconcurrentes.
Ignorer une réponse UI n'annule ni uneanalyse ni unemail déjàreçus parserveur.

Preuves : before-fix-valid-fixtures.log :7échecs comportementaux reproduits
avantcode. before-fix.log contientaussi uneerreurdefixture initiale (verdict/score),
nepasl'assimiler àpreuveproduit. frontend-typecheck-initial.log : typeTimerNode
incorrect, corrigé ennombreWindow ; frontend-regex-initial.log : ancienregex
attendait awaitJSONenligne, adaptéàgardeobsolescence sansassouplirledécodeur.
frontend-final.log :147tests auteurPASS/types/build. principal-final.log :
151testsPASS/types/build aprèsintégration de4tests derevueindépendante.

Les modes navigateur historiques doiventresterinchangés ; nouveau --stale-response
retient puislivre une réponseHTTP200 réelle aprèsédition sansmodifier soncorps.
Les preuves initiales navigateur sontdeséchecs decoordinationfixture conservés
séparément : ellesneprouventpas unequalification navigateur réussie.
Aucun déploiement, moteurfinancier/auth/TTL modifié ni parité native revendiquée.

Recette finale HEALTH_STALE_RESPONSE_BROWSER_20261202T0525Z PASS, pinsstables,
0browsererror/0requêtehorsloopback, frontend/backendexit0. Deuxcaptures finales
masquées réellementouvertes parroot. HTTP503/200/200/200 observés,5POSTidentiques,
2scans/1grant/1row/gen2/1email. Codeéditéjamais soumis ; ancien200exactforwardé
nefaitpasréapparaître score/erreur/partage, cache100retrouvéparactionmanuelle,
puislangueMQL effaceà nouveau. Score100fixture≠performance ni preuvefinancière.
Le SHAduvraiAPIResponseavantforwarding estcontrôlé ; aucuneconsommation ducorps
obsolèteparlapage revendiquée. Le secondéchec navigateur attendait requestfinished
(corpsentièrementreçu) alorsque response observeheaders/status : attente retirée
auprofitducontrat réel. Aucunecause interneChrome spécifique n'est établie.
