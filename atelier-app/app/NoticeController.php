<?php

namespace App;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/** Ручной повтор неотправленного письма администратором. */
class NoticeController
{
    /** Уйдёт при ближайшем запуске atelier:notify, если повод ещё актуален. */
    public function retry(Request $request, int $id)
    {
        abort_unless($request->user()->isAdmin(), 403);
        $notice = DB::table('notices')->find($id, ['order_id', 'request_id']);
        abort_unless($notice, 404);
        DB::table('notices')->where('id', $id)->whereNotNull('error')->whereIn('state', ['pending', 'failed'])
            ->update(['state' => 'pending', 'next_at' => now(), 'attempts' => 0]);
        return redirect($notice->order_id ? '/atelier/orders/'.$notice->order_id : '/atelier/requests/'.$notice->request_id);
    }
}
