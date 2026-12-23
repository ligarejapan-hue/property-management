<?php
/**
 * Plugin Name: Ligare 無料査定フォーム
 * Description: 売却ページ用の簡易無料査定フォーム。ショートコード [ligare_satei_form] で設置。必須はお名前と電話番号のみ。送信内容はメール通知と管理画面「査定依頼」に保存。
 * Version: 1.0.6
 * Author: Ligare Japan
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class Ligare_Satei_Form {

	const CPT        = 'ligare_satei';
	const NONCE      = 'ligare_satei_nonce';
	const OPTION_KEY = 'ligare_satei_options';
	const VERSION    = '1.0.6';
	const HONEYPOT   = 'ligare_hp_field';
	// reCAPTCHA v3（キーは Contact Form 7 の設定から読む。値はここに書かない）
	const RC_FIELD     = 'ligare_rc';
	const RC_ACTION    = 'satei_submit';
	const RC_THRESHOLD = 0.5; // この点数未満を「要確認」にする
	// ChatGPT 広告（OpenAI）の計測。ピクセルIDは設定画面で直せる（空なら何も出さない）
	const OAI_PIXEL_DEFAULT = 'VNAfDDdehuNro1yEkeUiaf';

	public function __construct() {
		add_action( 'init', array( $this, 'register_cpt' ) );
		add_action( 'template_redirect', array( $this, 'guard_direct_thanks' ) );
		add_shortcode( 'ligare_satei_form', array( $this, 'render_form' ) );
		add_action( 'admin_post_nopriv_ligare_satei_submit', array( $this, 'handle_submit' ) );
		add_action( 'admin_post_ligare_satei_submit', array( $this, 'handle_submit' ) );
		add_action( 'wp_enqueue_scripts', array( $this, 'enqueue' ) );
		add_action( 'admin_menu', array( $this, 'settings_menu' ) );
		add_action( 'admin_init', array( $this, 'settings_init' ) );
		add_filter( 'manage_' . self::CPT . '_posts_columns', array( $this, 'admin_columns' ) );
		add_action( 'manage_' . self::CPT . '_posts_custom_column', array( $this, 'admin_column_content' ), 10, 2 );
		add_filter( 'post_row_actions', array( $this, 'row_actions' ), 10, 2 );
		add_action( 'admin_post_ligare_satei_mark', array( $this, 'handle_mark' ) );
		add_filter( 'views_edit-' . self::CPT, array( $this, 'list_views' ) );
		add_action( 'pre_get_posts', array( $this, 'filter_list' ) );
		add_action( 'wp_head', array( $this, 'openai_pixel_head' ), 1 );
	}

	/* ---------- 設定 ---------- */

	private function options() {
		$defaults = array(
			'notify_email' => get_option( 'admin_email' ),
			'phone'        => '03-6823-2760',
			'hours'        => '平日 10:00〜19:00',
			'thanks_text'  => 'お申し込みありがとうございます。担当者より1営業日以内にご連絡いたします。',
			'openai_pixel_id' => self::OAI_PIXEL_DEFAULT,
		);
		return wp_parse_args( get_option( self::OPTION_KEY, array() ), $defaults );
	}

	public function settings_menu() {
		add_submenu_page(
			'edit.php?post_type=' . self::CPT,
			'査定フォーム設定',
			'設定',
			'manage_options',
			'ligare-satei-settings',
			array( $this, 'settings_page' )
		);
	}

	public function settings_init() {
		register_setting( 'ligare_satei', self::OPTION_KEY, array( $this, 'sanitize_options' ) );
	}

	public function sanitize_options( $input ) {
		return array(
			'notify_email' => sanitize_text_field( $input['notify_email'] ?? '' ),
			'phone'        => sanitize_text_field( $input['phone'] ?? '' ),
			'hours'        => sanitize_text_field( $input['hours'] ?? '' ),
			'thanks_text'  => sanitize_textarea_field( $input['thanks_text'] ?? '' ),
			'openai_pixel_id' => self::clean_pixel_id( $input['openai_pixel_id'] ?? '' ),
		);
	}

	public function settings_page() {
		$o = $this->options();
		?>
		<div class="wrap">
			<h1>査定フォーム設定</h1>
			<p>固定ページや投稿に <code>[ligare_satei_form]</code> と書くとフォームが表示されます。</p>
			<form method="post" action="options.php">
				<?php settings_fields( 'ligare_satei' ); ?>
				<table class="form-table">
					<tr><th>通知先メール</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[notify_email]" value="<?php echo esc_attr( $o['notify_email'] ); ?>"><p class="description">複数ある場合はカンマ区切り</p></td></tr>
					<tr><th>電話番号</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[phone]" value="<?php echo esc_attr( $o['phone'] ); ?>"></td></tr>
					<tr><th>受付時間</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[hours]" value="<?php echo esc_attr( $o['hours'] ); ?>"></td></tr>
					<tr><th>送信完了メッセージ</th><td><textarea class="large-text" rows="3" name="<?php echo self::OPTION_KEY; ?>[thanks_text]"><?php echo esc_textarea( $o['thanks_text'] ); ?></textarea></td></tr>
					<tr><th>OpenAI ピクセルID</th><td><input type="text" class="regular-text" name="<?php echo self::OPTION_KEY; ?>[openai_pixel_id]" value="<?php echo esc_attr( $o['openai_pixel_id'] ); ?>"><p class="description">ChatGPT 広告の成果の計測に使います（フォームのあるページだけに出します）。空にすると計測のタグを出しません。英数字と _ - だけ使えます。</p></td></tr>
				</table>
				<?php submit_button(); ?>
			</form>
		</div>
		<?php
	}

	/* ---------- 保存先（管理画面「査定依頼」） ---------- */

	public function register_cpt() {
		register_post_type(
			self::CPT,
			array(
				'labels'       => array(
					'name'          => '査定依頼',
					'singular_name' => '査定依頼',
					'menu_name'     => '査定依頼',
				),
				'public'       => false,
				'show_ui'      => true,
				'show_in_menu' => true,
				'menu_icon'    => 'dashicons-clipboard',
				'supports'     => array( 'title' ),
				'capability_type' => 'post',
				'capabilities' => array( 'create_posts' => 'do_not_allow' ),
				'map_meta_cap' => true,
			)
		);
		register_post_type(
			'ligare_satei_bot',
			array(
				'labels'          => array(
					'name'          => 'ボット記録',
					'singular_name' => 'ボット記録',
					'menu_name'     => 'ボット記録',
				),
				'public'          => false,
				'show_ui'         => true,
				'show_in_menu'    => 'edit.php?post_type=' . self::CPT,
				'supports'        => array( 'title' ),
				'capability_type' => 'post',
				'capabilities'    => array( 'create_posts' => 'do_not_allow' ),
				'map_meta_cap'    => true,
			)
		);
	}

	public function admin_columns( $columns ) {
		return array(
			'cb'      => $columns['cb'],
			'title'   => 'お名前',
			'suspect' => '要確認',
			'tel'     => '電話番号',
			'address' => '物件の所在地',
			'contact' => '希望連絡方法',
			'page'    => '送信元ページ',
			'date'    => '受付日時',
		);
	}

	public function admin_column_content( $col, $post_id ) {
		switch ( $col ) {
			case 'suspect':
				if ( get_post_meta( $post_id, 'spam_suspect', true ) ) {
					echo '<strong style="color:#b32d2e;">' . esc_html( '要確認' ) . '</strong><br><small>' . esc_html( '迷惑送信の疑い' ) . '</small>';
					$why = get_post_meta( $post_id, 'spam_reason', true );
					if ( '' !== (string) $why ) {
						echo '<br><small>' . esc_html( $why ) . '</small>';
					}
				} else {
					$cleared = get_post_meta( $post_id, 'spam_cleared', true );
					if ( '' !== (string) $cleared ) {
						echo '<small>' . esc_html( '通常に戻し済み（' . $cleared . '）' ) . '</small>';
					}
				}
				$unverified = get_post_meta( $post_id, 'recaptcha_unverified', true );
				if ( '' !== (string) $unverified ) {
					echo '<br><small style="color:#8a6100;">' . esc_html( 'reCAPTCHA未確認（' . $unverified . '）' ) . '</small>';
				}
				$score = get_post_meta( $post_id, 'recaptcha_score', true );
				if ( '' !== (string) $score ) {
					echo '<br><small>' . esc_html( 'reCAPTCHA点数 ' . $score ) . '</small>';
				}
				break;
			case 'tel':
				$tel = get_post_meta( $post_id, 'tel', true );
				echo '<a href="tel:' . esc_attr( preg_replace( '/[^0-9+]/', '', $tel ) ) . '">' . esc_html( $tel ) . '</a>';
				break;
			case 'address':
				echo esc_html( get_post_meta( $post_id, 'address', true ) );
				break;
			case 'contact':
				echo esc_html( get_post_meta( $post_id, 'contact', true ) );
				$t = get_post_meta( $post_id, 'time', true );
				if ( $t ) {
					echo '<br><small>' . esc_html( $t ) . '</small>';
				}
				break;
			case 'page':
				echo esc_html( get_post_meta( $post_id, 'source', true ) );
				break;
		}
	}

	/* 一覧の上の「すべて｜公開済み」の並びに「reCAPTCHA未確認 (件数)」を足す */
	public function list_views( $views ) {
		$q       = new WP_Query(
			array(
				'post_type'      => self::CPT,
				'post_status'    => array( 'publish', 'pending', 'draft', 'private', 'future' ),
				'meta_query'     => array( array( 'key' => 'recaptcha_unverified', 'compare' => 'EXISTS' ) ),
				'fields'         => 'ids',
				'posts_per_page' => 1,
			)
		);
		$active  = self::is_unverified_filter();
		$url     = add_query_arg( array( 'post_type' => self::CPT, 'ligare_rc' => 'unverified' ), admin_url( 'edit.php' ) );
		if ( $active && isset( $views['all'] ) ) {
			$views['all'] = str_replace( array( ' class="current"', 'aria-current="page"' ), '', $views['all'] );
		}
		$views['ligare_rc_unverified'] = '<a href="' . esc_url( $url ) . '"' . ( $active ? ' class="current" aria-current="page"' : '' ) . '>'
			. esc_html( 'reCAPTCHA未確認' ) . ' <span class="count">(' . (int) $q->found_posts . ')</span></a>';
		return $views;
	}

	private static function is_unverified_filter() {
		return isset( $_GET['ligare_rc'] ) && 'unverified' === sanitize_key( wp_unslash( $_GET['ligare_rc'] ) );
	}

	public function filter_list( $query ) {
		global $pagenow;
		if ( ! is_admin() || ! $query->is_main_query() || 'edit.php' !== $pagenow || self::CPT !== $query->get( 'post_type' ) || ! self::is_unverified_filter() ) {
			return;
		}
		$query->set( 'meta_query', array( array( 'key' => 'recaptcha_unverified', 'compare' => 'EXISTS' ) ) );
	}

	/* 一覧の各行に「通常に戻す」「要確認にする」 */
	public function row_actions( $actions, $post ) {
		if ( ! $post || self::CPT !== $post->post_type || 'trash' === $post->post_status || ! current_user_can( 'edit_post', $post->ID ) ) {
			return $actions;
		}
		$to  = get_post_meta( $post->ID, 'spam_suspect', true ) ? 'normal' : 'suspect';
		$url = wp_nonce_url(
			add_query_arg(
				array(
					'action' => 'ligare_satei_mark',
					'post'   => $post->ID,
					'to'     => $to,
				),
				admin_url( 'admin-post.php' )
			),
			'ligare_satei_mark_' . $post->ID
		);
		$actions['ligare_satei_mark'] = '<a href="' . esc_url( $url ) . '">' . esc_html( 'normal' === $to ? '通常に戻す' : '要確認にする' ) . '</a>';
		return $actions;
	}

	public function handle_mark() {
		$post_id = isset( $_GET['post'] ) ? absint( $_GET['post'] ) : 0;
		$to      = isset( $_GET['to'] ) ? sanitize_key( wp_unslash( $_GET['to'] ) ) : '';
		check_admin_referer( 'ligare_satei_mark_' . $post_id );
		$post = get_post( $post_id );
		if ( ! $post || self::CPT !== $post->post_type || ! current_user_can( 'edit_post', $post_id ) || ! in_array( $to, array( 'normal', 'suspect' ), true ) ) {
			wp_die( esc_html( 'この操作はできません。' ), '', array( 'response' => 403 ) );
		}
		$user = wp_get_current_user();
		$who  = $user->display_name ? $user->display_name : $user->user_login;
		$when = current_time( 'Y-m-d H:i' );
		if ( 'normal' === $to ) {
			// 理由（spam_reason）は記録として残し、要確認の印だけ外す
			delete_post_meta( $post_id, 'spam_suspect' );
			update_post_meta( $post_id, 'spam_cleared', $when . ' ' . $who );
		} else {
			update_post_meta( $post_id, 'spam_suspect', '1' );
			delete_post_meta( $post_id, 'spam_cleared' );
			if ( '' === (string) get_post_meta( $post_id, 'spam_reason', true ) ) {
				update_post_meta( $post_id, 'spam_reason', '手で要確認にした（' . $when . ' ' . $who . '）' );
			}
		}
		$back = wp_get_referer();
		wp_safe_redirect( $back ? $back : admin_url( 'edit.php?post_type=' . self::CPT ) );
		exit;
	}

	/* ---------- ChatGPT 広告（OpenAI）の計測 ---------- */

	private static function clean_pixel_id( $v ) {
		$v = preg_replace( '/[^A-Za-z0-9_-]/', '', (string) $v );
		return substr( $v, 0, 64 );
	}

	private function openai_pixel_id() {
		return self::clean_pixel_id( $this->options()['openai_pixel_id'] );
	}

	/* フォーム（ショートコード）のあるページか */
	private static function page_has_form() {
		if ( ! is_singular() ) {
			return false;
		}
		$post = get_queried_object();
		return ( $post instanceof WP_Post ) && has_shortcode( $post->post_content, 'ligare_satei_form' );
	}

	/* フォームのあるページの <head> の先頭近くに、ピクセルの設定を1回だけ出す。入力内容は渡さない */
	public function openai_pixel_head() {
		static $done = false;
		$id = $this->openai_pixel_id();
		if ( $done || '' === $id || ! self::page_has_form() ) {
			return;
		}
		$done = true;
		echo '<script>!function(w,d,s,u){if(w.oaiq)return;var q=function(){q.q.push(arguments)};q.q=[];w.oaiq=q;var j=d.createElement(s);j.async=1;j.src=u;var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(j,f);}(window,document,"script","https://bzrcdn.openai.com/sdk/oaiq.min.js");oaiq("init",{pixelId:' . wp_json_encode( $id ) . ',debug:false});</script>' . "\n";
	}

	/* 本当に申し込みが完了した画面（done・送信の印あり）でだけ、成果を1回送る。読み込み直しでは送らない */
	private function openai_lead_script() {
		static $done = false;
		if ( $done || '' === $this->openai_pixel_id() ) {
			return '';
		}
		$done = true;
		return '<script>(function(){if(!window.oaiq)return;var k="ligare_oai_lead",t=Date.now();try{var p=Number(sessionStorage.getItem(k));if(p&&t-p<600000)return;sessionStorage.setItem(k,String(t))}catch(e){}window.oaiq("measure","lead_created",{type:"customer_action"});})();</script>';
	}

	/* ---------- 表示 ---------- */

	public function enqueue() {
		wp_register_style( 'ligare-satei', plugins_url( 'form.css', __FILE__ ), array(), self::VERSION );
		// 送信前の入力確認（素の JS・ファイルは増やさずインラインで出す）
		wp_register_script( 'ligare-satei', false, array(), self::VERSION, true );
		wp_add_inline_script( 'ligare-satei', $this->inline_js() );
	}

	/**
	 * 電話番号の全角英数字・全角記号・ハイフン類を半角に直す。
	 */
	public static function normalize_tel( $tel ) {
		$tel = (string) $tel;
		if ( function_exists( 'mb_convert_kana' ) ) {
			$tel = mb_convert_kana( $tel, 'as', 'UTF-8' );
		} else {
			$tel = strtr(
				$tel,
				array(
					'０' => '0', '１' => '1', '２' => '2', '３' => '3', '４' => '4',
					'５' => '5', '６' => '6', '７' => '7', '８' => '8', '９' => '9',
					'－' => '-', '＋' => '+', '（' => '(', '）' => ')', '　' => ' ',
				)
			);
		}
		// 全角ハイフン以外のハイフン・ダッシュ・長音記号も「-」に
		$tel = str_replace( array( '‐', '‑', '‒', '–', '—', '―', '−', 'ー', 'ｰ', '﹣' ), '-', $tel );
		return trim( $tel );
	}

	/**
	 * 半角に直した電話番号の数字が10桁以上あるか。
	 */
	public static function is_valid_tel( $tel ) {
		return strlen( preg_replace( '/[^0-9]/', '', self::normalize_tel( $tel ) ) ) >= 10;
	}

	private function inline_js() {
		return <<<'JS'
(function () {
	var forms = document.querySelectorAll('.ligare-satei__form');
	if (!forms.length) { return; }
	function digits(v) {
		v = String(v || '').replace(/[０-９]/g, function (c) {
			return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
		});
		return v.replace(/[^0-9]/g, '');
	}
	function clear(form) {
		var old = form.querySelectorAll('.ligare-satei__field-error');
		for (var i = 0; i < old.length; i++) { old[i].parentNode.removeChild(old[i]); }
		var bad = form.querySelectorAll('[aria-invalid="true"]');
		for (var j = 0; j < bad.length; j++) { bad[j].removeAttribute('aria-invalid'); }
	}
	function mark(field, text) {
		var label = field.closest ? field.closest('label') : field.parentNode;
		var anchor = label || field;
		var p = document.createElement('p');
		p.className = 'ligare-satei__field-error';
		p.setAttribute('role', 'alert');
		p.textContent = text;
		anchor.parentNode.insertBefore(p, anchor.nextSibling);
		field.setAttribute('aria-invalid', 'true');
	}
	for (var k = 0; k < forms.length; k++) {
		(function (form) {
			form.setAttribute('novalidate', 'novalidate');
			form.addEventListener('submit', function (e) {
				clear(form);
				var name = form.querySelector('[name="name"]');
				var tel = form.querySelector('[name="tel"]');
				var consent = form.querySelector('[name="consent"]');
				var first = null;
				if (name && name.value.replace(/[\s　]/g, '') === '') {
					mark(name, 'お名前を入力してください。');
					first = first || name;
				}
				if (tel && digits(tel.value).length < 10) {
					mark(tel, '電話番号を、市外局番から数字10桁以上で入力してください（例：090-1234-5678）。');
					first = first || tel;
				}
				if (consent && !consent.checked) {
					mark(consent, '「個人情報の取り扱いに同意する」にチェックを入れてください。');
					first = first || consent;
				}
				if (first) {
					e.preventDefault();
					try { first.focus(); } catch (err) {}
					return;
				}
				// reCAPTCHA v3：送る直前に券をもらう。もらえない・遅いときは券なしで送る（取りこぼさない）
				var key = form.getAttribute('data-rc-sitekey');
				var box = form.querySelector('input[name="ligare_rc"]');
				if (!key || !box) { return; }
				e.preventDefault();
				if (form.getAttribute('data-rc-busy') === '1') { return; }
				form.setAttribute('data-rc-busy', '1');
				var btn = form.querySelector('.ligare-satei__submit');
				if (btn) { btn.disabled = true; }
				var sent = false;
				var t0 = Date.now();
				function go(token) {
					if (sent) { return; }
					sent = true;
					box.value = token ? String(token) : '';
					HTMLFormElement.prototype.submit.call(form);
				}
				setTimeout(function () { go(''); }, 4000);
				(function wait() {
					var g = window.grecaptcha;
					if (g && typeof g.ready === 'function') {
						try {
							g.ready(function () {
								try {
									g.execute(key, { action: 'satei_submit' }).then(go, function () { go(''); });
								} catch (err) { go(''); }
							});
						} catch (err) { go(''); }
					} else if (Date.now() - t0 < 3000) {
						setTimeout(wait, 200);
					} else {
						go('');
					}
				})();
			});
		})(forms[k]);
	}
	// 戻るボタンで戻ったとき、押せないままにしない
	window.addEventListener('pageshow', function () {
		for (var n = 0; n < forms.length; n++) {
			forms[n].removeAttribute('data-rc-busy');
			var b = forms[n].querySelector('.ligare-satei__submit');
			if (b) { b.disabled = false; }
		}
	});
})();
JS;
	}

	public function render_form( $atts ) {
		wp_enqueue_style( 'ligare-satei' );
		$o      = $this->options();
		$status = isset( $_GET['satei'] ) ? sanitize_key( $_GET['satei'] ) : '';
		$reason = isset( $_GET['satei_reason'] ) ? sanitize_key( $_GET['satei_reason'] ) : '';
		if ( ( 'thanks' === $status || 'done' === $status ) && empty( $_COOKIE['ligare_satei_sent'] ) ) {
			$this->log_bot( '完了画面を直接表示（' . $status . '）', get_the_title() );
		}
		$tel_href = 'tel:' . preg_replace( '/[^0-9+]/', '', $o['phone'] );

		ob_start();
		?>
		<div class="ligare-satei" id="satei">
			<?php if ( 'thanks' === $status || 'done' === $status ) : ?>
				<div class="ligare-satei__thanks">
					<p><strong>無料査定のお申し込みを受け付けました</strong></p>
					<p><?php echo nl2br( esc_html( $o['thanks_text'] ) ); ?></p>
				</div>
				<?php
				// GA4 の satei_submit と同じ数え方: 要確認（thanks）と、完了URLの直接表示（送信の印なし）では送らない
				if ( 'done' === $status && ! empty( $_COOKIE['ligare_satei_sent'] ) ) {
					echo $this->openai_lead_script(); // phpcs:ignore WordPress.Security.EscapeOutput -- 固定の文字列だけ
				}
				?>
			<?php else : ?>
				<?php
				wp_enqueue_script( 'ligare-satei' );
				$rc_sitekey = self::recaptcha_keys()['site'];
				if ( '' !== $rc_sitekey ) {
					self::enqueue_recaptcha( $rc_sitekey );
				}
				?>
				<?php if ( 'error' === $status && 'expired' === $reason ) : ?>
					<p class="ligare-satei__error">ページの有効期限が切れたため、送信できませんでした。お手数ですが、ページを読み込み直して、もう一度お送りください。</p>
				<?php elseif ( 'error' === $status ) : ?>
					<p class="ligare-satei__error">お名前と電話番号をご確認のうえ、もう一度お送りください。</p>
				<?php endif; ?>

				<h2 class="ligare-satei__title">無料査定を申し込む</h2>
				<p class="ligare-satei__lead"><strong>お名前と電話番号だけ</strong>でお送りいただけます（ほかは任意）。査定・ご相談は無料で、売却を前提にしません。しつこい電話はいたしません。</p>
				<p class="ligare-satei__phone">お電話でも承ります（<?php echo esc_html( $o['hours'] ); ?>）<a href="<?php echo esc_attr( $tel_href ); ?>"><?php echo esc_html( $o['phone'] ); ?></a></p>

				<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="ligare-satei__form"<?php echo '' !== $rc_sitekey ? ' data-rc-sitekey="' . esc_attr( $rc_sitekey ) . '"' : ''; ?>>
					<input type="hidden" name="action" value="ligare_satei_submit">
					<input type="hidden" name="source" value="<?php echo esc_attr( get_the_title() ); ?>">
					<input type="hidden" name="redirect" value="<?php echo esc_url( get_permalink() ); ?>">
					<?php wp_nonce_field( self::NONCE, self::NONCE ); ?>
					<?php $lg_t = time(); ?>
					<input type="hidden" name="ligare_t" value="<?php echo esc_attr( $lg_t ); ?>">
					<input type="hidden" name="ligare_ts" value="<?php echo esc_attr( hash_hmac( 'sha256', (string) $lg_t, self::bot_key() ) ); ?>">
					<input type="hidden" name="ligare_js" value="">
					<input type="hidden" name="ligare_gclid" value="">
					<?php if ( '' !== $rc_sitekey ) : ?>
					<input type="hidden" name="<?php echo esc_attr( self::RC_FIELD ); ?>" value="">
					<?php endif; ?>

					<label>お名前 <span class="req">必須</span>
						<input type="text" name="name" required autocomplete="name">
					</label>
					<label>電話番号 <span class="req">必須</span>
						<input type="tel" name="tel" required autocomplete="tel" inputmode="tel">
					</label>
					<label>物件の所在地 <span class="opt">任意</span>
						<input type="text" name="address" placeholder="例：世田谷区上馬4丁目" autocomplete="off">
					</label>
					<label>メールアドレス <span class="opt">任意</span>
						<input type="email" name="email" autocomplete="email">
					</label>
					<fieldset>
						<legend>ご希望の連絡方法 <span class="opt">任意</span></legend>
						<label class="inline"><input type="radio" name="contact" value="電話">電話</label>
						<label class="inline"><input type="radio" name="contact" value="メール">メール</label>
						<label class="inline"><input type="radio" name="contact" value="どちらでも" checked>どちらでも</label>
					</fieldset>
					<label>連絡のつきやすい時間帯 <span class="opt">任意</span>
						<input type="text" name="time" placeholder="例：平日の午後">
					</label>
					<label>ご要望・ご質問 <span class="opt">任意</span>
						<textarea name="message" rows="3"></textarea>
					</label>

					<div class="ligare-satei__hp" aria-hidden="true">
						<label>この欄は空のままにしてください<input type="text" name="<?php echo esc_attr( self::HONEYPOT ); ?>" tabindex="-1" autocomplete="off"></label>
					</div>

					<details class="ligare-satei__privacy">
						<summary>個人情報の取り扱いについて</summary>
						<p>ご入力いただいた個人情報は、無料査定のご連絡と、不動産に関するご相談への対応のためにのみ利用します。法令に基づく場合を除き、ご本人の同意なく第三者に提供することはありません。</p>
					</details>
					<label class="inline consent"><input type="checkbox" name="consent" value="1" required>個人情報の取り扱いに同意する</label>

					<p class="ligare-satei__notice">営業・売り込みを目的としたお問い合わせは、お断りしております。</p>
					<button type="submit" class="ligare-satei__submit">無料査定を申し込む</button>
					<script>(function(f){if(!f){return;}var s=function(){var j=f.querySelector('input[name="ligare_js"]');if(j){j.value='1';}};['focusin','pointerdown','keydown','touchstart'].forEach(function(e){f.addEventListener(e,s,{once:true});});try{var m=location.search.match(/[?&]gclid=([^&]+)/);var g=m?decodeURIComponent(m[1]):sessionStorage.getItem('ligare_gclid');if(m){sessionStorage.setItem('ligare_gclid',g);}if(g){f.querySelector('input[name="ligare_gclid"]').value=g;}}catch(x){}})(document.currentScript&&document.currentScript.closest('form'));</script>
				</form>
			<?php endif; ?>
		</div>
		<?php
		return ob_get_clean();
	}

	/* ---------- 送信処理 ---------- */

	private static function bot_key() {
		return wp_salt( 'nonce' ) . 'ligare_satei_t';
	}

	/*
	 * reCAPTCHA v3 のキーを Contact Form 7 の設定から読む（オプション wpcf7 の recaptcha、
	 * または wp-config.php の WPCF7_RECAPTCHA_SITEKEY / WPCF7_RECAPTCHA_SECRET）。
	 * シークレットキーは Google への確認にだけ使い、画面・ログ・メールには出さない。
	 */
	private static function recaptcha_keys() {
		$site   = '';
		$secret = '';
		if ( class_exists( 'WPCF7_RECAPTCHA' ) && method_exists( 'WPCF7_RECAPTCHA', 'get_instance' ) ) {
			$service = WPCF7_RECAPTCHA::get_instance();
			if ( $service && method_exists( $service, 'get_sitekey' ) && method_exists( $service, 'get_secret' ) ) {
				$site   = (string) $service->get_sitekey();
				$secret = '' !== $site ? (string) $service->get_secret( $site ) : '';
			}
		}
		if ( '' === $site || '' === $secret ) {
			// Contact Form 7 が読めないときは、保存場所を直接見る
			$site   = '';
			$secret = '';
			$opt    = get_option( 'wpcf7' );
			if ( is_array( $opt ) && ! empty( $opt['recaptcha'] ) && is_array( $opt['recaptcha'] ) ) {
				foreach ( $opt['recaptcha'] as $k => $v ) {
					$site   = (string) $k;
					$secret = (string) $v;
					break;
				}
			}
		}
		if ( '' === $site || '' === $secret ) {
			return array( 'site' => '', 'secret' => '' );
		}
		return array( 'site' => $site, 'secret' => $secret );
	}

	/* Google の reCAPTCHA 部品。Contact Form 7 が読み込んでいればそれを使い、二重には読み込まない */
	private static function enqueue_recaptcha( $sitekey ) {
		if ( ! wp_script_is( 'google-recaptcha', 'registered' ) ) {
			wp_register_script(
				'google-recaptcha',
				add_query_arg( array( 'render' => $sitekey ), 'https://www.google.com/recaptcha/api.js' ),
				array(),
				'3.0',
				true
			);
		}
		wp_enqueue_script( 'google-recaptcha' );
	}

	/*
	 * Google に点数を問い合わせる。
	 * 戻り値 state: ok（しきい値以上）/ low（しきい値未満）/ unverified（確認できなかった＝通常として扱う）
	 */
	private function recaptcha_check() {
		$keys = self::recaptcha_keys();
		if ( '' === $keys['site'] ) {
			return array( 'state' => 'unverified', 'why' => 'キーが読めない' );
		}
		$token = isset( $_POST[ self::RC_FIELD ] ) ? sanitize_text_field( wp_unslash( $_POST[ self::RC_FIELD ] ) ) : '';
		if ( '' === $token ) {
			return array( 'state' => 'unverified', 'why' => '券なし' );
		}
		$res = wp_remote_post(
			'https://www.google.com/recaptcha/api/siteverify',
			array(
				'timeout' => 5,
				'body'    => array(
					'secret'   => $keys['secret'],
					'response' => $token,
				),
			)
		);
		if ( is_wp_error( $res ) || 200 !== (int) wp_remote_retrieve_response_code( $res ) ) {
			return array( 'state' => 'unverified', 'why' => '通信エラー' );
		}
		$body = json_decode( wp_remote_retrieve_body( $res ), true );
		if ( ! is_array( $body ) ) {
			return array( 'state' => 'unverified', 'why' => '通信エラー' );
		}
		if ( empty( $body['success'] ) ) {
			$codes = array();
			foreach ( (array) ( $body['error-codes'] ?? array() ) as $c ) {
				$c = sanitize_key( (string) $c );
				if ( '' !== $c ) {
					$codes[] = $c;
				}
			}
			return array( 'state' => 'unverified', 'why' => 'Googleの判定エラー' . ( $codes ? '：' . implode( ',', array_slice( $codes, 0, 3 ) ) : '' ) );
		}
		if ( isset( $body['action'] ) && self::RC_ACTION !== $body['action'] ) {
			return array( 'state' => 'unverified', 'why' => '用途が違う券' );
		}
		if ( ! isset( $body['score'] ) || ! is_numeric( $body['score'] ) ) {
			return array( 'state' => 'unverified', 'why' => '点数なし' );
		}
		$score = (float) $body['score'];
		return array(
			'state' => $score < self::RC_THRESHOLD ? 'low' : 'ok',
			// 0.30 → 0.3（四捨五入で 0.45 が 0.5 と表示されないよう小数2桁まで）
			'score' => rtrim( rtrim( number_format( $score, 2, '.', '' ), '0' ), '.' ),
		);
	}

	/* ボットと判断した送信・完了画面の直接表示を「ボット記録」に残す（お客様の申込には使わない） */
	private function log_bot( $reason, $source = '' ) {
		$count = wp_count_posts( 'ligare_satei_bot' );
		if ( $count && isset( $count->private ) && (int) $count->private > 5000 ) {
			return;
		}
		$ip    = sanitize_text_field( wp_unslash( $_SERVER['REMOTE_ADDR'] ?? '' ) );
		$ua    = sanitize_text_field( wp_unslash( $_SERVER['HTTP_USER_AGENT'] ?? '' ) );
		$ref   = esc_url_raw( wp_unslash( $_SERVER['HTTP_REFERER'] ?? '' ) );
		$gclid = sanitize_text_field( wp_unslash( $_POST['ligare_gclid'] ?? ( $_GET['gclid'] ?? '' ) ) );
		$post_id = wp_insert_post(
			array(
				'post_type'   => 'ligare_satei_bot',
				'post_status' => 'private',
				'post_title'  => $reason . ' / ' . $ip . ' / 広告経由:' . ( '' !== $gclid ? 'あり' : 'なし' ) . ' / ' . mb_substr( $ua, 0, 60 ),
			)
		);
		if ( $post_id && ! is_wp_error( $post_id ) ) {
			foreach ( compact( 'reason', 'ip', 'ua', 'ref', 'gclid', 'source' ) as $k => $v ) {
				update_post_meta( $post_id, $k, $v );
			}
		}
	}

	private static function mark_sent() {
		setcookie( 'ligare_satei_sent', '1', time() + 120, COOKIEPATH ? COOKIEPATH : '/', COOKIE_DOMAIN, is_ssl(), true );
	}

	/* 完了画面のURLを申込なしで直接開いたら、ボット記録に残して元のページへ戻す（計測に数えさせない） */
	public function guard_direct_thanks() {
		if ( is_admin() || ! isset( $_GET['satei'] ) ) {
			return;
		}
		$status = sanitize_key( wp_unslash( $_GET['satei'] ) );
		if ( ( 'thanks' !== $status && 'done' !== $status ) || ! empty( $_COOKIE['ligare_satei_sent'] ) ) {
			return;
		}
		$this->log_bot( '完了画面を直接表示（' . $status . '）', is_singular() ? get_the_title( get_queried_object_id() ) : '' );
		wp_safe_redirect( remove_query_arg( array( 'satei', 'satei_reason' ) ), 302 );
		exit;
	}

	public function handle_submit() {
		$redirect = isset( $_POST['redirect'] ) ? esc_url_raw( wp_unslash( $_POST['redirect'] ) ) : home_url( '/' );

		// nonce が無効（期限切れなど）→ 成功を装わず、読み込み直しを案内する
		if ( ! isset( $_POST[ self::NONCE ] ) || ! wp_verify_nonce( sanitize_text_field( wp_unslash( $_POST[ self::NONCE ] ) ), self::NONCE ) ) {
			wp_safe_redirect( add_query_arg( array( 'satei' => 'error', 'satei_reason' => 'expired' ), $redirect ) . '#satei' );
			exit;
		}

		// ハニーポット（旧フォームの name="website" も、更新前のキャッシュから届く分として見る）
		$suspect = ! empty( $_POST[ self::HONEYPOT ] ) || ! empty( $_POST['website'] );

		$name    = sanitize_text_field( wp_unslash( $_POST['name'] ?? '' ) );
		$tel     = self::normalize_tel( sanitize_text_field( wp_unslash( $_POST['tel'] ?? '' ) ) );
		$address = sanitize_text_field( wp_unslash( $_POST['address'] ?? '' ) );
		$email   = sanitize_email( wp_unslash( $_POST['email'] ?? '' ) );
		$contact = sanitize_text_field( wp_unslash( $_POST['contact'] ?? '' ) );
		$time    = sanitize_text_field( wp_unslash( $_POST['time'] ?? '' ) );
		$message = sanitize_textarea_field( wp_unslash( $_POST['message'] ?? '' ) );
		$source  = sanitize_text_field( wp_unslash( $_POST['source'] ?? '' ) );
		$consent = ! empty( $_POST['consent'] );

		// 人の操作の確認（入力時に JS が入れる印と、フォーム表示から送信までの秒数）
		$js_ok      = isset( $_POST['ligare_js'] ) && '1' === $_POST['ligare_js'];
		$lg_t       = isset( $_POST['ligare_t'] ) ? (int) $_POST['ligare_t'] : 0;
		$lg_sig     = sanitize_text_field( wp_unslash( $_POST['ligare_ts'] ?? '' ) );
		$time_ok    = $lg_t > 0 && hash_equals( hash_hmac( 'sha256', (string) $lg_t, self::bot_key() ), $lg_sig ) && ( time() - $lg_t ) >= 3;
		$bot_reason = array();
		if ( $suspect ) {
			$bot_reason[] = '隠し欄に入力';
		}
		if ( ! $js_ok ) {
			$bot_reason[] = '入力操作なし';
		}
		if ( ! $time_ok ) {
			$bot_reason[] = '送信が速すぎる';
		}
		// reCAPTCHA v3：点数が低いときだけ要確認に足す。確認できなかったときは通常のまま（印だけ残す）
		$rc = $this->recaptcha_check();
		if ( 'low' === $rc['state'] ) {
			$bot_reason[] = 'reCAPTCHAの点数が低い（' . $rc['score'] . '）';
		}
		if ( $bot_reason ) {
			$suspect = true;
		}

		$tel_ok = self::is_valid_tel( $tel );
		if ( $suspect ) {
			// 隠し欄に入力あり：お名前と電話番号がそろっていなければボットとみなして捨てる（画面は thanks）
			if ( '' === $name || ! $tel_ok ) {
				$this->log_bot( implode( '・', $bot_reason ), $source );
				self::mark_sent();
				wp_safe_redirect( add_query_arg( 'satei', 'thanks', $redirect ) . '#satei' );
				exit;
			}
		} elseif ( '' === $name || ! $tel_ok || ! $consent ) {
			wp_safe_redirect( add_query_arg( 'satei', 'error', $redirect ) . '#satei' );
			exit;
		}

		// 管理画面に保存
		$post_id = wp_insert_post(
			array(
				'post_type'   => self::CPT,
				'post_status' => 'publish',
				'post_title'  => $name,
			)
		);
		if ( $post_id ) {
			foreach ( compact( 'tel', 'address', 'email', 'contact', 'time', 'message', 'source' ) as $k => $v ) {
				update_post_meta( $post_id, $k, $v );
			}
			update_post_meta( $post_id, 'ip', sanitize_text_field( $_SERVER['REMOTE_ADDR'] ?? '' ) );
			if ( $suspect ) {
				update_post_meta( $post_id, 'spam_suspect', '1' );
				update_post_meta( $post_id, 'spam_reason', implode( '・', $bot_reason ) );
			}
			if ( isset( $rc['score'] ) ) {
				update_post_meta( $post_id, 'recaptcha_score', $rc['score'] );
			}
			if ( 'unverified' === $rc['state'] ) {
				update_post_meta( $post_id, 'recaptcha_unverified', $rc['why'] );
			}
		}

		// メール通知
		$o    = $this->options();
		$to   = array_map( 'trim', explode( ',', $o['notify_email'] ) );
		$subj = ( $suspect ? '【要確認】' : '' ) . '【無料査定】' . $name . ' 様' . ( $address ? '（' . $address . '）' : '' );
		$body = ( $suspect ? '※要確認：迷惑送信の疑いがあります（' . implode( '・', $bot_reason ) . "）。申込者への自動返信は送っていません。内容をご確認のうえ対応してください。\n\n" : '' )
			. "サイトから無料査定の申し込みがありました。\n\n"
			. "お名前：{$name}\n"
			. "電話番号：{$tel}\n"
			. "物件の所在地：{$address}\n"
			. "メール：{$email}\n"
			. "希望連絡方法：{$contact}\n"
			. "連絡のつきやすい時間帯：{$time}\n"
			. "ご要望：\n{$message}\n\n"
			. "送信元ページ：{$source}\n"
			. '受付日時：' . current_time( 'Y-m-d H:i' ) . "\n"
			. '管理画面：' . admin_url( 'edit.php?post_type=' . self::CPT ) . "\n";
		$headers = array( 'Content-Type: text/plain; charset=UTF-8' );
		if ( $email ) {
			$headers[] = 'Reply-To: ' . $email;
		}
		wp_mail( $to, $subj, $body, $headers );

		// 申込者への自動返信（メールがある場合・要確認のものには送らない）
		if ( $email && ! $suspect ) {
			wp_mail(
				$email,
				'【リガーレジャパン】無料査定のお申し込みを受け付けました',
				"{$name} 様\n\n無料査定のお申し込みありがとうございます。\n担当者より1営業日以内にご連絡いたします。\n\nお急ぎの場合は {$o['phone']}（{$o['hours']}）までお電話ください。\n\n株式会社リガーレジャパン\n",
				$headers
			);
		}

		self::mark_sent();
		// ボットの疑いがない申込は done、要確認は thanks。GA4 の satei_submit は satei=done で数える
		wp_safe_redirect( add_query_arg( 'satei', $suspect ? 'thanks' : 'done', $redirect ) . '#satei' );
		exit;
	}
}

new Ligare_Satei_Form();
