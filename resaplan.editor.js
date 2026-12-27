// Interactive cell editor (edit mode only).
// - hovering a cell highlights it in blue (see resaplan.css);
// - dragging over several cells of a room column fuses them into a single
//   multi-row cell (same DOM as a server-rendered fused entry), which then
//   becomes directly editable (contenteditable);
// - a "Couleur" color picker plus a Delete button are displayed at the bottom
//   of the selection; while editing, the cell shows the picked color instead of
//   the selection blue;
// - clicking an existing entry selects its whole (possibly multi-row) block and
//   makes it editable; clicking outside the selection commits it;
// - commit semantics: if no text was entered, nothing is committed; if text was
//   entered, the fused cell stays fused with the entered text and the selected
//   color; on delete (Supprimer button or emptied text), the cell is unfused and
//   left without background color;
// - the DOM only reflects the current visual state; what will be committed is
//   tracked solely in the pendingEdits list, and the form fields
//   ("{date}_{room}" and "{date}_{room}_color") are only created when the form
//   is submitted.
//
// DEFAULT_EVENT_COLOR is defined by an inline script in the page before this
// file is loaded.

var pendingEdits = [];      // list of operations to commit on submission
var activeSelection = null; // { cell, colorBtn, wrap, deleted }
var dragCells = null;       // cells currently highlighted by the drag
var dragAnchor = null;      // cell where the current drag started

// All editable cells of the same room, within the same table only: the two
// days of a week-end are rendered as independent tables.
function roomColumnCells(cell) {
    var room = $(cell).attr('data-room');
    return $(cell).closest('table').find('td.editcell[data-room="' + room + '"]').toArray();
}

// Text of an editable cell, with <br> / </div> (produced by contenteditable
// for Enter) converted back to "\n" line breaks, so they are stored as such in
// the database. (.text() alone would drop <br> tags without any newline.)
function cellText(cell) {
    var html = $(cell).html() || '';
    html = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/div>/gi, '\n');
    return $('<div>').html(html).text();
}

function expandRun(td) {
    // read with attr(): data() caches values and would not see later updates
    var text = $(td).attr('data-text');
    if (text === '' || text === undefined) return [td];
    var color = $(td).attr('data-color');
    var cells = roomColumnCells(td);
    var i = cells.indexOf(td);
    var lo = i, hi = i;
    while (lo > 0 && $(cells[lo-1]).attr('data-text') == text && $(cells[lo-1]).attr('data-color') == color) lo--;
    while (hi < cells.length - 1 && $(cells[hi+1]).attr('data-text') == text && $(cells[hi+1]).attr('data-color') == color) hi++;
    return cells.slice(lo, hi + 1);
}

// Fuse dragged cells into a single rowspan cell, exactly like a fused entry
// rendered by the server: the covered cells are removed from the DOM and the
// first cell carries the rowspan and the merged list of covered hours.
// Returns the single cell to edit.
function fuseCells(cells) {
    if (cells.length <= 1) return cells[0];
    var first = cells[0];
    var dates = [];
    for (var c = 0; c < cells.length; c++) {
        dates = dates.concat(String($(cells[c]).attr('data-dates')).split(','));
        if (c > 0) $(cells[c]).remove();
    }
    $(first).attr('rowspan', cells.length).attr('data-dates', dates.join(','));
    return first;
}

// Column of each cell of a table, following the HTML table layout algorithm
// (cells are shifted right by rowspans coming from rows above).
function tableColumnMap(table) {
    var occupied = {}; // "row,col" -> true
    var map = new Map();
    $(table).find('tr').each(function(r) {
        var col = 0;
        $(this).children('td,th').each(function() {
            while (occupied[r + ',' + col]) col++;
            map.set(this, col);
            var rs = parseInt($(this).attr('rowspan')) || 1;
            for (var k = 1; k < rs; k++) occupied[(r + k) + ',' + col] = true;
            col++;
        });
    });
    return map;
}

// Column of a room in its table, from the order of the data-room attributes in
// the header row (column 0 is the hour column). All rows must respect this
// order: for each room, either a cell for it sits at its expected position, or
// an earlier cell's rowspan covers the row.
function roomColumnIndex($cell) {
    var room = $cell.attr('data-room');
    var headerRooms = $cell.closest('table').find('tr').has('th').first()
        .children('th').map(function() { return $(this).attr('data-room'); }).get();
    return 1 + headerRooms.indexOf(room);
}

// Insert $td into $tr at column colIndex (columns of existing cells come from
// colMap). The cell for colIndex is absent (covered by a rowspan) precisely in
// the rows we insert into, so we insert before the first cell whose column is
// greater than colIndex, or append if there is none.
function insertCellAtColumn($tr, $td, colIndex, colMap) {
    var inserted = false;
    $tr.children('td').each(function() {
        if (!inserted && colMap.get(this) >= colIndex) { $td.insertBefore(this); inserted = true; }
    });
    if (!inserted) $tr.append($td);
}

// Split a fused (rowspan > 1) cell back into individual per-hour cells,
// recreating the covered cells in the rows below. The resulting cells have no
// background color. Works the same for JS-fused and server-rendered cells.
function unfuseCell(cell) {
    var $cell = $(cell);
    // no background color after unfuse, even for a single (non-fused) cell
    $cell[0].style.backgroundColor = '';
    $cell.attr('data-text', '').text('');
    var span = parseInt($cell.attr('rowspan')) || 1;
    $cell.attr('rowspan', 1); // every cell bears an explicit rowspan, even 1
    if (span <= 1) return; // single cell: nothing to split
    var dates = String($cell.attr('data-dates')).split(',');
    var room = $cell.attr('data-room');
    var color = $cell.attr('data-color');
    $cell.attr('data-dates', dates[0]);
    var table = $cell.closest('table')[0];
    var colIndex = roomColumnIndex($cell); // from the header's data-room order
    var colMap = tableColumnMap(table);    // computed after the rowspan removal
    var $row = $cell.parent('tr');
    for (var i = 1; i < span && i < dates.length; i++) {
        var $tr = $row.nextAll('tr').eq(i - 1);
        if (!$tr.length) break;
        var $td = $('<td class="editcell"></td>')
            .attr('rowspan', 1)
            .attr('data-dates', dates[i])
            .attr('data-room', room)
            .attr('data-text', '')
            .attr('data-color', color);
        insertCellAtColumn($tr, $td, colIndex, colMap);
    }
}

// Release after a kept edit: the cell stays fused and keeps the color that is
// to be committed; the DOM attributes are synced so reopening sees the new values.
function releaseEdited(sel, text, color) {
    $(sel.cell).attr('data-color', color).attr('data-text', text);
    sel.cell.style.backgroundColor = color;
    $(sel.cell).removeAttr('contenteditable').removeClass('sel');
    sel.wrap.remove();
    activeSelection = null;
}

// Release after a deletion or an empty edit: unfuse the cell (even a single
// one) and leave it without background color.
function releaseDeleted(sel) {
    $(sel.cell).removeAttr('contenteditable').removeClass('sel');
    unfuseCell(sel.cell);
    sel.wrap.remove();
    activeSelection = null;
}

// Record the current selection as an operation to commit, then release the cell.
// If no text was entered (and Delete was not used), nothing is committed.
function commitSelection() {
    if (!activeSelection) return;
    var sel = activeSelection;
    var cell = sel.cell;
    // an empty text with the Delete button means "delete the entry" (the
    // backend removes rows whose submitted value is empty)
    var text = sel.deleted ? '' : $.trim(cellText(cell));
    var color = sel.colorBtn.val() || DEFAULT_EVENT_COLOR;
    if (sel.deleted || text !== '') {
        // the (possibly fused) cell lists every covered hour in data-dates
        pendingEdits.push({ room: $(cell).attr('data-room'),
                             dates: String($(cell).attr('data-dates')).split(','),
                             text: text, color: color });
    }
    if (sel.deleted || text === '')
        releaseDeleted(sel);  // deleted / nothing entered: unfuse, no background
    else
        releaseEdited(sel, text, color); // edited: stays fused, keeps the color
}

// Make the given cell directly editable and show the "Couleur" color picker
// plus the Delete button at the bottom of the selection.
function openSelection(cell) {
    commitSelection();
    var $cell = $(cell);
    $cell.attr('contenteditable', 'true').addClass('sel');
    // attr(), not data(): data() would return the value cached at first read
    var color = $cell.attr('data-color') || DEFAULT_EVENT_COLOR;
    var btn = $('<input type="color" class="color-btn" />').val(color);
    var label = $('<label class="color-label">Couleur</label>');
    // while editing, the cell shows the picked color instead of the selection
    // blue: inline with !important wins over the .sel stylesheet rule
    cell.style.setProperty('background-color', color, 'important');
    btn.on('input', function() { cell.style.setProperty('background-color', btn.val(), 'important'); });
    var del = $('<button type="button" class="btn btn-danger btn-xs del-btn">Supprimer</button>');
    del.on('click', function() {
        if (!activeSelection) return;
        $(activeSelection.cell).html('').attr('data-text', ''); // clear the entry visually
        activeSelection.deleted = true;
        commitSelection(); // empty text => the entry is deleted on submit
    });
    var wrap = $('<div class="color-btn-wrap"></div>').append(label).append(btn).append(del);
    $('body').append(wrap);
    // the (possibly fused) cell spans the whole selection vertically
    wrap.css({ top: $cell.offset().top + $cell.outerHeight(), left: $cell.offset().left });
    activeSelection = { cell: cell, colorBtn: btn, wrap: wrap, deleted: false };
    $cell.focus();
}

$(document).on('mousedown', 'td.editcell', function(e) {
    if (activeSelection && activeSelection.cell == this)
        return; // already editing this cell: just place the caret
    // A pending, uncommitted selection must be committed (or unfused) before
    // the new drag starts: fusing removes the covered cells from the DOM, and
    // unfusing afterwards would then operate on a detached cell.
    commitSelection();
    e.preventDefault();
    dragCells = [this];
    dragAnchor = this;
    $('td.editcell').removeClass('sel');
    $(this).addClass('sel');
});

$(document).on('mouseenter', 'td.editcell', function() {
    if (!dragCells) return;
    if ($(this).attr('data-room') != $(dragAnchor).attr('data-room')) return;
    // a drag selection may only span empty cells: a cell that already has an
    // entry never joins the selection
    if ($(this).attr('data-text') !== '') return;
    var cells = roomColumnCells(this);
    var i0 = cells.indexOf(dragAnchor);
    var i1 = cells.indexOf(this);
    if (i0 < 0 || i1 < 0) return;
    // grow from the start cell toward the hovered one, stopping at the first
    // non-empty cell (the start cell itself may be non-empty: then the drag
    // stays a single cell and mouseup turns it into click-to-edit)
    var dir = i1 >= i0 ? 1 : -1;
    var end = i0;
    for (var i = i0; i != i1 + dir; i += dir) {
        if ($(cells[i]).attr('data-text') !== '') break;
        end = i;
    }
    dragCells = cells.slice(Math.min(i0, end), Math.max(i0, end) + 1);
    $('td.editcell').removeClass('sel');
    $(dragCells).addClass('sel');
});

$(document).on('mouseup', function() {
    if (!dragCells) return;
    var cells = dragCells;
    dragCells = null;
    dragAnchor = null;
    if (cells.length == 1 && $(cells[0]).attr('data-text') !== '' && $(cells[0]).attr('data-text') !== undefined) {
        cells = expandRun(cells[0]); // click on an existing entry: edit its whole block
    }
    openSelection(fuseCells(cells)); // dragged cells fuse before becoming editable
});

// Clicking outside the current selection (and outside the button bar) commits it.
$(document).on('mousedown', function(e) {
    if (!activeSelection) return;
    if ($(e.target).closest('td.editcell').length) return;
    if ($(e.target).closest('.color-btn-wrap').length) return;
    commitSelection();
});

// Enter inserts a new line in the cell (default contenteditable behavior);
// the edit is committed by clicking outside the cell or on submit.

$('#modif').on('submit', function() {
    commitSelection();
    for (var e = 0; e < pendingEdits.length; e++) {
        var ed = pendingEdits[e];
        for (var d = 0; d < ed.dates.length; d++) {
            var key = ed.dates[d] + '_' + ed.room;
            $('<input>').attr({ type: 'hidden', name: key, value: ed.text }).appendTo('#modif');
            $('<input>').attr({ type: 'hidden', name: key + '_color', value: ed.color }).appendTo('#modif');
        }
    }
    pendingEdits = [];
});

// If there are committed-but-unsubmitted changes, ask the user before leaving
// the page (standard browser dialog).
window.addEventListener('beforeunload', function(e) {
    if (pendingEdits.length === 0) return;
    e.preventDefault();
    e.returnValue = '';
});
